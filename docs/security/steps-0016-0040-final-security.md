# ধাপ ১৬–৪০ চক্র: শেষ সংযোগের Security adversarial যাচাই

পরিধি: এই চক্রে নতুন বসানো তিনটি আক্রমণ-পৃষ্ঠ — (১) পাসকি রুট
(`apps/api/src/server/passkey-wiring.js`, নকশা
`docs/architecture/steps-0016-0020-passkey-design.md` §৭ ও হুমকি
তালিকা), (২) ক্লায়েন্ট `idempotencyKey` (`apps/web/src/api.js`,
`apps/mobile/src/api-client.js`) ও সার্ভার পক্ষে তার replay আচরণ,
(৩) ধাপ ২১–৪০ wiring-এর পুরোনো ফাঁক `GET /rbac/matrix` প্ল্যাটফর্ম
গ্রিড ফাঁস সত্যিই বন্ধ কিনা। কোড বদলানো হয়নি; শুধু যাচাই ও এই
প্রতিবেদন। গ্রাহক ০, আয় ০, পাইলট ০।

পদ্ধতি: নিজের probe স্ক্রিপ্ট repo-র বাইরে (`/tmp/sec-probe-16-40.mjs`)
লিখে আসল HTTP সার্ভার (`createWiredApp`, in-memory মোড, আসল
ES256 স্বাক্ষরসহ software test-authenticator) বসিয়ে চালানো হয়েছে।
সঙ্গে বিদ্যমান পরীক্ষা দুটি ফাইলও চালানো হয়েছে:
`passkey-wiring.test.js` + `steps-0021-0040-wiring.test.js` —
১১টি পরীক্ষা, ১১ পাস, ০ ব্যর্থ।

## গণনা: আক্রমণ-চেষ্টা ৪৫, আটকানো ৪৫, সফল ০

| দল | চেষ্টা | আটকানো | ফল |
|---|---|---|---|
| Origin জালিয়াতি (login/options: ভুয়া, অনুপস্থিত, suffix-trick `example.com.evil.com`, http downgrade, CORS-অনুমোদিত কিন্তু RP নয়, port-সহ, বড় হাতের host; login/verify: ভুয়া ও অনুপস্থিত Origin header) | ৯ | ৯ | সব 403 `CSRF_FORBIDDEN`, কোনো চ্যালেঞ্জ/সেশন মেলেনি |
| CSRF ছাড়া/ভুয়া টোকেনে register options, register verify, delete; cross-site Origin-এ register/delete; আক্রমণের পর credential অক্ষত কিনা | ৭ | ৭ | সব 403; credential তালিকায় ১টাই অক্ষত |
| অন্যের credential: বিদেশি delete, অজানা id delete (আকার হুবহু এক কিনা), বিদেশি তালিকা, অন্যের credential নিজের হিসাবে register | ৪ | ৪ | delete দুটোই হুবহু একই 401 `PASSKEY_FAILED` (details নেই) — অস্তিত্ব-ফাঁসের oracle নেই; তালিকা ফাঁকা; register 401 সাধারণ |
| পুনঃব্যবহার/জালিয়াতি: assertion replay, বদলানো স্বাক্ষর, অজানা credential, clientDataJSON-এ ভুয়া ceremony origin, পোড়া চ্যালেঞ্জে শুধরে আবার চেষ্টা, চার ব্যর্থতার ত্রুটি-আকার হুবহু এক কিনা | ৬ | ৬ | সব একই সাধারণ 401 `PASSKEY_FAILED`, অভ্যন্তরীণ কারণ (details/reason) কোনোটিতেই ফাঁস হয়নি |
| Session fixation: লগইনের আগে বসানো (planted) সেশন নিয়ে পাসকি লগইন | ১ | ১ | লগইন 200, টোকেন বদলেছে, planted সেশনে `/auth/me` 401 — উপস্থাপিত সেশন বাতিল |
| পুরোনো step-up (১১ মিনিট পর): register options, register verify, delete | ৩ | ৩ | তিনটিই 401 `MFA_REQUIRED` (`step_up_required`) |
| Kill-switch পাশ কাটানো: `module` বন্ধে register options ও verify; লগইন খোলা থাকে কিনা (নকশা §২.৩) | ৩ | ৩ | register দুটোই 503 `MODULE_DISABLED`; পাসকি লগইন 200 (নকশা অনুযায়ী ইচ্ছাকৃত — freeze মালিককে বাইরে রাখে না) |
| Idempotency replay চুরি (নিচে বিস্তারিত) | ৪ | ৪ | অন্যের কীতে replay/তথ্য মেলেনি |
| `GET /rbac/matrix` স্পট-চেক (নিচে) | ৪ | ৪ | প্ল্যাটফর্ম গ্রিড ফাঁস বন্ধ |
| Config না থাকলে তথ্য ফাঁস: login/options ও তালিকা | ২ | ২ | কোনো options/challenge মেলেনি (নিচে P3 পর্যবেক্ষণ) |
| হার-সীমা এড়ানো: `X-Forwarded-For` ঘুরিয়ে login/options ও login/verify বালতি | ২ | ২ | দুটোতেই ঠিক ৩০টির পর ৩১তমে 429 — XFF বিশ্বাস করা হয় না (trustProxy ছাড়া) |

## IdempotencyKey বিস্তারিত

- ক্লায়েন্ট: web ও mobile দুটোতেই প্রাথমিক পথ
  `crypto.randomUUID()` — অনুমানযোগ্য নয়। fallback
  (`Math.random()` + `Date.now()`, `apps/web/src/api.js:38-43`,
  `apps/mobile/src/api-client.js:38-43`) দুর্বল, কিন্তু নিচের
  সার্ভার-আচরণের কারণে তা দিয়ে অন্যের replay চুরি হয় না (P3)।
- সার্ভার: রেকর্ডের চাবি `(account_id, idempotency_key)`
  (migration `0006`, primary key) — কী হিসাব-বাঁধা। আসল HTTP
  probe-এ: ভুক্তভোগীর কী + একই payload দিয়ে আক্রমণকারীর চেষ্টা
  409 `SUBDOMAIN_TAKEN` (ভুক্তভোগীর tenant id/replay মেলেনি);
  একই কী + আক্রমণকারীর নিজের payload-এ আক্রমণকারীর নিজের নতুন
  tenant তৈরি হয়েছে (201, ভিন্ন id) — ভুক্তভোগীর কিছুই ফেরত
  আসেনি; creation-status oracle-এ আক্রমণকারী শুধু নিজের রেকর্ডই
  দেখেছে; মালিকের নিজের replay অক্ষত (200, `replayed: true`,
  একই id)।
- দুর্বল কিন্তু আকার-ঠিক কী (`aaaaaaaaaaaaaaa1`) সার্ভার গ্রহণ
  করে — প্রভাব শুধু নিজের হিসাবেই সীমিত, অন্যের ক্ষতি probe-এ
  প্রমাণিত হয়নি।

## RBAC matrix স্পট-চেক

- অননুমোদিত: `GET /api/v1/rbac/matrix` 401।
- সাধারণ লগইন-করা ব্যবহারকারী: 403 `PERMISSION_DENIED`, কোনো
  গ্রিড তথ্য নেই।
- Tenant owner (নিজের tenant থাকা সত্ত্বেও): 403।
- `GET /api/v1/rbac/permission-matrix?scope=platform`: 403;
  নিজের tenant গ্রিড (`scope=tenant`) owner-এর জন্য 200 — প্রত্যাশিত।
- পুরোনো ফাঁক (যেকোনো লগইন-করা ব্যবহারকারীকে প্ল্যাটফর্ম গ্রিড)
  বন্ধ — স্পট-চেকে প্রমাণিত।

## P3 পর্যবেক্ষণ (বাধা নয়, সফল আক্রমণ নয়)

1. RBAC 403 উত্তরে প্রয়োজনীয় অনুমতির নাম
   (`platform.rbac.read`) message ও details-এ থাকে। গ্রিড ফাঁস
   নয়; অনুমতির নাম জানা আক্রমণকারীকে পরের ধাপের লক্ষ্য দেয়
   মাত্র। চাইলে সাধারণ বার্তায় নামানো যায়।
2. পাসকি config না থাকলে: Origin header ছাড়া 503
   `MODULE_DISABLED` (`reason: not_configured`), বার্তায় পরিবেশ
   চলকের **নাম** থাকে (মান নয়)। কিন্তু RP-আকারের Origin header
   দিলে config না থাকায় সেই origin CORS তালিকায় নেই বলে আগেই
   403 `CSRF_FORBIDDEN` আসে — আচরণ অসামঞ্জস্যপূর্ণ হলেও তথ্য
   ফাঁস নয়; মোতায়েনে web origin আলাদা CORS config-এ থাকলে এই
   403 দেখা যাবে না।
3. Idempotency fallback-এ `Math.random()` — হিসাব-বাঁধা
   সার্ভার-চাবির কারণে cross-account ঝুঁকি প্রমাণিত হয়নি, তবু
   `crypto.getRandomValues` fallback ভালো অভ্যাস।

কোনো P1/P2 পাওয়া যায়নি।

## সৎভাবে আটকানো (পাস বলে চালানো নয়)

- আসল PostgreSQL-এ migration `0007` (পাসকি) ও `0006`
  (tenant creation) প্রয়োগ এবং পারমাণবিক বিবৃতির আসল আচরণ —
  এই যাচাই in-memory মোডে; PostgreSQL পথ fake-pool SQL আকার
  পর্যন্তই আগের ধাপে মাপা।
- আসল যন্ত্র/ব্রাউজারে WebAuthn (platform passkey, security key,
  মোবাইল) — প্রমাণ software authenticator-এর আসল স্বাক্ষরে
  কোড-স্তরে।
- RP ডোমেইন মোতায়েন: আসল ডোমেইন/DNS-এ `WEBAUTHN_RP_ID`/
  origins বসিয়ে প্রান্ত-থেকে-প্রান্ত চলা — ডোমেইন এলে যাচাই
  বাকি।
- বহু-instance-এ ভাগ-করা হার-সীমা গণনা (এখন প্রক্রিয়া-ভিত্তিক)।

## রায়

**পাস (কোড-স্তর)** — ৪৫টি আক্রমণ-চেষ্টার ৪৫টিই আটকানো, সফল
০, P1/P2 নেই, P3 পর্যবেক্ষণ ৩টি উপরে লিখিত। উপরের আটকানো
তালিকা (আসল PostgreSQL, আসল যন্ত্র, RP ডোমেইন মোতায়েন)
প্রান্ত-থেকে-প্রান্ত প্রমাণের জন্য বাকি — সেগুলো পাস বলে দাবি
করা হচ্ছে না। গ্রাহক ০, আয় ০, পাইলট ০।
