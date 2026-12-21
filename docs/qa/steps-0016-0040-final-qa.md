# ধাপ ১৬–৪০ চক্র — শেষ সংযোগ QA প্রতিবেদন

তারিখ: ২০২৬-১২-২১। ভূমিকা: QA Engineer। কোড বদলানো হয়নি;
শুধু যাচাই ও এই প্রতিবেদন। push হয়নি, PROGRESS ছোঁয়া হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০ — কোনো ট্র্যাকশন দাবি নয়।

## রায়

**পাস** (নির্ধারিত তিনটি যাচাই-বিষয়ে)। P1 ত্রুটি ০টি।
একটি P2 খোলা বিষয় আছে (নিচে) যা এই চক্রের দাবির বাইরে,
কিন্তু ব্যবহারকারীর হাতে পাসকি পৌঁছানোর আগে লাগবে।

## ১. পাসকি রুট সংযোগ (ধাপ ১৬–২০, নকশা §৭)

Developer-এর দাবি নিজে চালিয়ে মিলেছে:

| দাবি | নিজে চালানো ফল |
| --- | --- |
| আসল-HTTP পরীক্ষা ৭/৭ | `passkey-wiring.test.js` **৭/৭ পাস** |
| server tests ৩০৪/৩০৪ | `apps/api/src/server/tests/` ৩৯ ফাইল, **৩০৪/৩০৪ পাস**, ০ fail, ০ skip |
| ৬ রুট মাউন্ট | কোডে ৬ রুট (`passkey-wiring.js` `createPasskeyRoutes`), OpenAPI অংশে ৬ পথই আছে (`register/options`, `register/verify`, `login/options`, `login/verify`, `passkeys`, `passkeys/:id`) |
| config না থাকলে সৎ 503 | নিজের probe-এ প্রমাণিত (নিচে A1–A4) |

নকশা §৭-এর সঙ্গে মিল: config env থেকে (`WEBAUTHN_RP_ID/NAME/
ORIGINS`, `server.js` process.env পাঠায়), আংশিক config-এ boot
ব্যর্থ (পরীক্ষায় প্রমাণিত), RP origin CORS allowlist-এ যোগ হয়,
login verify বিদ্যমান `issueSessionForVerifiedAccount` পথে সেশন
দেয়, উপস্থাপিত পুরোনো সেশন বাতিল হয়, `PASSKEY_FAILED` বিবরণ
ছাড়া যায়, ঘোষিত হার-সীমা প্রতি রুটে বসানো।

## ২. ওয়েব/মোবাইল ক্লায়েন্টে ভাড়াটে idempotencyKey

- `apps/web/src/api.js` `tenantCreate` ও
  `apps/mobile/src/api-client.js` `createTenant`: কলার কী দিলে
  সেটাই যায়, না দিলে (বা খালি/অ-string হলে) নতুন কী বানায় —
  `crypto.randomUUID()` থাকলে সেটা, না হলে সময়+এলোমেলো অংশ।
  দুই ক্ষেত্রেই আকার সার্ভারের ১৬–১২৮ অক্ষর `[A-Za-z0-9_-]`-এর
  মধ্যে (probe E1–E6)।
- আগের প্রতিবেদনের "ক্লায়েন্ট কী পাঠায় না, তাই 400" বাধাটা
  এখন নেই: web ও mobile real-api e2e-তে কী ছাড়া ডাকা
  `tenantCreate`/`createTenant` আসল সার্ভারে সফল (web-এ ৪টি,
  mobile-এ ২টি এমন কল; দুই e2e ফাইলই পাস)।

## ৩. ধাপ ২১–৪০ wiring — স্পট-চেক

আগের প্রতিবেদন (`steps-0021-0040-wiring-qa.md`) দাবি করেছিল
server ২৯৭/২৯৭; এখন পাসকি যোগ হয়ে ৩০৪/৩০৪ — অর্থাৎ আগের
সব পরীক্ষা এখনো পাস, নতুন ৭টি যোগ হয়েছে, কোনো regression
নেই। নিজের probe-এ স্পট-চেক: slug-check taken/free ঠিক,
creation-status নিজের ২০০ / অন্যের ৪০৪, recovery আসল ও
অজানা ইমেইলে একই ২০২, matrix অননুমোদিত ৪০১, পুরোনো
`/rbac/matrix` tenantId ছাড়া সদস্যের জন্য ৪০৩ — সব ঠিক।

## নিজের স্বাধীন probe (৩২/৩২ পাস)

Repo-র বাইরে `/tmp`-তে লেখা probe, আসল HTTP-তে দুটি সার্ভার
(config ছাড়া ও configসহ) তুলে চালানো:

- **A (config ছাড়া):** ৬ রুটের মধ্যে লগইন করা ব্যবহারকারীর
  ৪টি (register options/verify, list, delete) ও public ২টি
  (login options/verify) — সব **503 `MODULE_DISABLED`,
  `details.reason = "not_configured"`**। পাসওয়ার্ড লগইন তখনো
  ২০০। অননুমোদিত register/options config ছাড়াও আগে ৪০১
  (auth গেট আগে — তথ্য ফাঁস নয়, ঠিক আচরণ)।
- **B (configসহ):** ভুল Origin-এ login options **৪০৩
  `origin_mismatch`**, Origin না থাকলেও ৪০৩, allowlist-এর
  বাইরের subdomain-ও ৪০৩; ঠিক Origin-এ ২০০ ও challenge।
  অননুমোদিত register/options ৪০১, list ৪০১।
- **C (ভাড়াটে idempotency):** একই কী+একই তথ্য: প্রথম ২০১
  `replayed=false`, replay ২০০ একই id `replayed=true`, তালিকায়
  ওই slug-এর ভাড়াটে ঠিক **১টি** (দ্বিতীয় তৈরি হয়নি)। একই
  কী+ভিন্ন তথ্য **৪০৯**। কী না দিলে ৪০০, ছোট কী ৪০০, ভুল
  অক্ষরের কী ৪০০।
- **D (২১–৪০ স্পট-চেক):** উপরের ৩ নম্বর অংশ।
- **E (ক্লায়েন্ট কী):** web/mobile দুটোতেই বানানো কী regex
  `^[A-Za-z0-9_-]{16,128}$` মানে, প্রতি কলে আলাদা, কলারের কী
  হুবহু যায়।

## চালানো পরীক্ষার হিসাব

| স্যুট | ফল |
| --- | --- |
| `passkey-wiring.test.js` | ৭/৭ |
| পুরো server tests (৩৯ ফাইল) | ৩০৪/৩০৪ |
| mobile `tenant-security.test.js` (১৪) + web `real-api-e2e` (৮) + mobile `real-api-e2e` (৮) | ৩০/৩০ |
| নিজের probe | ৩২/৩২ |

পুরো repo-র test suite চালানো হয়নি; উপরের হিসাবই দাবি।

## ত্রুটি তালিকা

- **P1:** নেই।
- **P2 (খোলা, এই চক্রের দাবির বাইরে):** নকশা §৭.৫-এর ওয়েব
  পর্দা (নিরাপত্তা-সেটিংসে পাসকি তালিকা/যোগ/বাতিল, লগইন
  পর্দায় পাসকি প্রবেশ) এখনো বানানো হয়নি — `apps/web/src` ও
  `apps/mobile/src`-তে `passkey` শব্দটাই ০ বার। রুট তৈরি,
  কিন্তু ব্যবহারকারী UI থেকে পাসকি ব্যবহার করতে পারবেন না।
  পরের চক্রে এটি না হলে ধাপ ১৬–২০ ব্যবহারকারীর কাছে পৌঁছাবে
  না।
- **P3:** কলার ভুল আকারের কী দিলে ক্লায়েন্ট তা হুবহু পাঠায় ও
  সার্ভার ৪০০ দেয় — সৎ আচরণ, তবে ক্লায়েন্টে আগাম যাচাই
  থাকলে ভুলটা আগে ধরা পড়ত। `crypto.randomUUID` না থাকলে
  fallback কী-তে `Math.random` — dedupe কী হিসেবে যথেষ্ট,
  গোপন নয়, কোডে তা লেখাও আছে।

## আটকানো / প্রমাণ হয়নি (সৎ তালিকা — পাস বলে চালানো নয়)

- **আসল PostgreSQL:** এই পরিবেশে DB নেই। পাসকি migration
  0007, recovery 0008, tenant-creation ও rbac store — কোড ও
  unit-স্তরের SQL মাত্র; live প্রয়োগ প্রমাণ হয়নি। সব
  আসল-HTTP প্রমাণ in-memory মোডে।
- **আসল যন্ত্র/ব্রাউজার WebAuthn:** পরীক্ষা core-এর software
  test-authenticator দিয়ে (আসল ES256 স্বাক্ষর); আসল ফোন/
  ব্রাউজার, আসল RP ডোমেইন, synced passkey — প্রমাণ হয়নি।
- **আসল মেইল:** recovery মেইল capturing fake দিয়ে; আসল
  provider-এ পৌঁছানো প্রমাণ হয়নি, mailer না থাকলে
  `not_configured` সৎভাবে আসে।
- আগের প্রতিবেদনের বাকি বাধা (matrix cross-instance version,
  repository-mode recovery-র atomicity, multi-instance guard)
  এই চক্রে বদলায়নি; সেগুলো আগের প্রতিবেদনেই আছে।
