# ধাপ ১৬–২০: ওয়েব পাসকি পর্দা — Security যাচাই (adversarial)

পরিধি: নকশা `docs/architecture/steps-0016-0020-passkey-design.md`
§৭.৫-এর ওয়েব পর্দা — `apps/web/src/passkey.js`,
`apps/web/src/api.js`-এর পাসকি অংশ ও `apps/web/src/main.js`-এর
পাসকি wiring (পড়া মাত্র)। core পাসকি যাচাই আগের প্রতিবেদনে
(`docs/security/steps-0016-0020-security.md`, ৮৫৯/৮৫৯) পাস;
এখানে শুধু পর্দা-স্তরের আক্রমণ। Security কোনো কোড বদলাননি,
push হয়নি, PROGRESS ছোঁয়া হয়নি। সমান্তরাল দলের (ধাপ ৪১–৬৫)
ফাইল ছোঁয়া হয়নি; avatars catalog ব্যর্থতা এই যাচাইয়ের বিষয় নয়।
গ্রাহক ০, আয় ০, পাইলট ০।

## ১. রায়

**ফেরত। P1 ০টি, P2 ১টি, P3 ৪টি।**

নিজের probe: **১৬৪ চেষ্টা / ১৪২ আটকানো / ২২ খোলা** (পর্দা-স্তরে)।
খোলা ২২টির বেশিরভাগই পরের স্তরে (api আকার-যাচাই, ব্রাউজারের
WebAuthn নিয়ম, সার্ভার core-এর UV/alg/format যাচাই,
`checkSession`-এর `/me` প্রমাণ) আটকায় — আসল সার্ভারের সঙ্গে
ভুয়া «লগইন হয়েছে» বা ভুয়া নিবন্ধন-সাফল্য তৈরি করা যায়নি।
তবু একটি P2 খোলা আছে: **সার্ভারের options উত্তর পর্দা হুবহু
বিশ্বাস করে** — বিকৃত/নামানো (downgrade করা) options এলে
দুর্বল অনুষ্ঠান (UV ছাড়া, attestation direct, RS256,
allowCredentials ঢোকানো) যন্ত্র পর্যন্ত পৌঁছে যায়। সার্ভার
শেষে প্রত্যাখ্যান করলেও যন্ত্রে অকেজো credential তৈরি,
UV-ছাড়া assertion যন্ত্র থেকে বের হওয়া এবং ব্যবহারকারীকে
ভুল অনুষ্ঠানে নেওয়া — এগুলো পর্দা-স্তরেই আটকানো উচিত।
বিদ্যমান পরীক্ষা: `apps/web/tests/passkey.test.js`
**২৬ চলল / ২৬ পাস / ০ ব্যর্থ** (নিজে চালানো)।

## ২. গোনা probe ফল (নিজে চালানো, ২০২৬-১২-২১)

Probe পদ্ধতি: আসল `passkey.js`/`api.js` মডিউল import করে ভুয়া
fetch ও ভুয়া `navigator.credentials` দিয়ে আক্রমণ চালানো;
`main.js` DOM ছাড়া চালানো যায় না বলে সেখানে source-pin যাচাই
(কোন শাখা কী ডাকে) — তা আলাদা করে বলা আছে।

| আক্রমণ-শ্রেণি | চেষ্টা | আটকানো | খোলা |
|---|---|---|---|
| label XSS/script injection | ১২ | ১২ | ০ |
| id/transports/labelValue/ত্রুটি-বার্তা XSS | ২৪ | ২৪ | ০ |
| credentialId/publicKey/userHandle/aaguid ফাঁস (তালিকা, পর্দা, credential JSON) | ১৫ | ১৫ | ০ |
| ভুয়া সার্ভার login উত্তর (mfaRequired ইত্যাদি) | ১১ | ৯ | ২ |
| ভুয়া সার্ভার revoke/shape উত্তর | ১০ | ১০ | ০ |
| বিকৃত register options | ১৮ | ৭ | ১১ |
| বিকৃত login options | ১০ | ৪ | ৬ |
| MFA_REQUIRED/PASSKEY_FAILED-এ সাইন-আউট বিভ্রান্তি | ১০ | ৯ | ১ |
| rememberMe জালিয়াতি | ১৭ | ১৭ | ০ |
| base64url বিকৃত ইনপুট | ১৯ | ১৭ | ২ |
| বিকৃত ইনপুটে অর্ধেক অবস্থা (create/get/verify ডাক) | ৩ | ৩ | ০ |
| বাতিল এক-ক্লিকে | ৭ | ৭ | ০ |
| টোকেন web storage/হেডার/লগে | ৮ | ৮ | ০ |
| **মোট** | **১৬৪** | **১৪২** | **২২** |

## ৩. যা শক্তভাবে আটকানো (প্রমাণসহ)

- **XSS (৩৬/৩৬):** `<script>`, `"><svg onload>`,
  `<img onerror>`, iframe srcdoc, math/details, `javascript:`
  লিংক, bidi-সহ payload — label, `data-id`, transports,
  label ইনপুটের value, লগইন/তালিকার ত্রুটি-বার্তা ও code —
  সব জায়গায় `escapeHtml` (`&<>"'`) দিয়ে escape; কোনো payload
  হুবহু HTML-এ আসেনি। `innerHTML` শুধু `main.js`-এর এক জায়গায়,
  আর পাসকি অংশের প্রতিটি সার্ভার-স্ট্রিং escape করা।
- **গোপন ক্ষেত্র ফাঁস (১৫/১৫):** সার্ভার তালিকায়
  `credentialId/publicKey/publicKeyCose/userHandle/aaguid/
  accountId/privateKey/token/challenge` ঢুকিয়ে দিলেও
  `normalizePasskeyView`-এর whitelist (৭ ক্ষেত্র: id, label,
  createdAt, lastUsedAt, transports, backedUp, cloneSuspected)
  সব ছেঁটে ফেলে; পর্দায় কোনো গোপন মান আসে না। যন্ত্রের উত্তরে
  বাড়তি ক্ষেত্র থাকলেও `credentialToJson` শুধু নথিভুক্ত
  ক্ষেত্র পাঠায়। userHandle শুধু login-verify payload-এ যায়
  (নকশা অনুযায়ীই), পর্দা/লগে নয়। পুরো `apps/web/src`-তে
  `console.*` **০টি** — লগে ফাঁসের পথ নেই।
- **সাইন-আউট বিভ্রান্তি (৯/১০):** ছয়টি পাসকি পথের 401-ই
  `onUnauthorized` hook ডাকে না (probe-এ প্রতিটিতে hook=০,
  code হুবহু ফেরত)। `MFA_REQUIRED` step-up পথে যায়,
  `PASSKEY_FAILED` লগইন পর্দায় সাধারণ ত্রুটি — কোনোটাই
  সাইন-আউট বলে চালানো হয় না। register/revoke-এর অন্য 401-এ
  `main.js` একবার পুনঃযাচাই (`handleUnauthorized`) করে,
  সেশন প্রমাণিত মৃত হলেই কেবল anonymous।
- **rememberMe (১৭/১৭):** `"true"`, `"on"`, `1`, `{}`, `[]`
  ইত্যাদি দুই স্তরেই (`loginWithPasskey` ও api) `false` হয়;
  শুধু আক্ষরিক boolean `true` টেকে। checkbox-ও
  `.checked === true` দিয়ে পড়া।
- **base64url (১৭/১৯ + অর্ধেক-অবস্থা ৩/৩):** padding, ভুল
  বর্ণমালা, অসম্ভব দৈর্ঘ্য, whitespace, অ-স্ট্রিং — সব
  `TypeError`। বিকৃত options-এ `credentials.create/get` ও
  verify কোনোটাই ডাকা হয় না; যন্ত্রের ফাঁকা উত্তরে verify
  ডাকা হয় না, বার্তা «বাতিল/শেষ হয়নি» শ্রেণির। অর্ধেক
  অবস্থা থাকে না।
- **বাতিল দুই-ধাপ (৭/৭):** অস্ত্র-সজ্জিত (armed) অবস্থায়
  confirmed বোতাম নেই; নিশ্চিতকরণ শুধু ওই একটি id-তেই বাঁধা;
  busy অবস্থায় confirm/cancel দুটোই disabled। `main.js`
  source-pin: unconfirmed ক্লিক শুধু `confirmId` বসায়, api
  ডাকে না; handler ও `revokePasskey` দুটোতেই busy guard;
  route বদলালে armed নিশ্চিতকরণ মুছে যায়। এক-ক্লিকে বাতিল
  হয় না।
- **টোকেন storage (৮/৮):** `passkey.js`-তে
  localStorage/sessionStorage/IndexedDB/cookie ছোঁয়া নেই।
  localStorage চাবি শুধু `main.locale`, `main.theme`,
  `main.walletId`। Authorization হেডার বানানো হয় না;
  `credentials: "include"`-এ কুকিই যায়, CSRF টোকেন শুধু
  স্মৃতিতে। register-options ও revoke-এ CSRF হেডার যায়,
  public login-options-এ যায় না। revoke id
  `encodeURIComponent` করা — `../../admin?x=1#y` পথ-ভাঙন
  আটকানো (probe-এ হুবহু encoded URL মিলেছে)।
- **ভুয়া shape/revoke (১০/১০):** `revoked:false/"true"/অনুপস্থিত`,
  passkey ছাড়া register-verify, id-ছাড়া/null/সংখ্যা-id সারি —
  সব `bad_response`, সাফল্য বলে চালানো হয় না।
  `mfaRequired:true` (accountId সহ বা ছাড়া) login-verify-তে
  `bad_response` — ভুয়া লগইন নয়।

## ৪. খোলা বিষয়

### P2-১. options পর্দায় pin করা নেই — downgrade যন্ত্র পর্যন্ত যায়

`registrationOptionsToPublicKey`/`authenticationOptionsToPublicKey`
সার্ভারের মান প্রায় হুবহু পাস করে। probe-এ খোলা (১৭টির মধ্যে
খালি challenge/user.id-এর ৩টি api স্তরেই `bad_response` —
সেগুলো বাদে বাকিগুলো রূপান্তর পেরিয়ে যায়):

- login: `userVerification:"discouraged"/"preferred"` হুবহু
  যন্ত্রে যায়; `allowCredentials`-এ ঢোকানো credential id
  গৃহীত হয় (নকশা §২.৪: discoverable, খালি থাকার কথা);
  ১-বাইট challenge গৃহীত; অন্য ডোমেইনের `rpId` রূপান্তরে
  গৃহীত (ব্রাউজার SecurityError দেবে — সেই স্তরে আটকায়)।
- register: `authenticatorSelection` spread করে হুবহু —
  `residentKey:"discouraged"`, `requireResidentKey:false`,
  UV discouraged সব যায়; selection অনুপস্থিত হলেও চলে;
  `attestation:"direct"` যায়; `alg:-257` (RS256) ও
  `alg:"-7"` (স্ট্রিং) যায়; ১-বাইট challenge, খালি exclude
  id, `timeout:-1`, scheme-সহ `rp.id` রূপান্তরে গৃহীত
  (শেষের কয়েকটি ব্রাউজার আটকাবে)।

স্তর-বিশ্লেষণ সৎভাবে: আসল সার্ভার core UV পতাকা, alg
(-7/-8) ও attestation format যাচাই করে প্রত্যাখ্যান করে
(`webauthn.ts`-এ UV বাধ্যতামূলক), তাই **এই পথে ভুয়া লগইন
বা ভুয়া নিবন্ধন end-to-end হয় না**। ক্ষতি যা থাকে:
(ক) UV-ছাড়া assertion যন্ত্র থেকে বের হয় — অধিকার-মাত্র
প্রমাণ নেটওয়ার্কে যায়, সার্ভার ফেললেও; (খ) যন্ত্রে
non-discoverable/অকেজো credential তৈরি হয়ে সার্ভারে
প্রত্যাখ্যাত হয় — ব্যবহারকারীর যন্ত্রে অনাথ পাসকি ও
বিভ্রান্তি; (গ) সার্ভার-পক্ষের ভুল/আপস হলে পর্দা শেষ
প্রতিরক্ষা হিসেবে কাজ করে না। নকশা §২.৩/§২.৪-এর মান
(UV required, residentKey required, attestation none,
শুধু -7/-8, খালি allowCredentials) পর্দায় pin করাই ঠিক
সমাধান: রূপান্তরে এই মানগুলো সার্ভার থেকে না নিয়ে নিজে
বসানো/যাচাই করা, challenge ও user.id-এর ন্যূনতম দৈর্ঘ্য
(যেমন ≥১৬ বাইট) ও exclude/allow descriptor-এর আকার যাচাই।

### P3-১. `mfaRequired` অ-boolean সত্য-মান গৃহীত

`{mfaRequired:"true", accountId:"a1"}` ও
`{mfaRequired:1, accountId:"a1"}` login-verify-তে সাফল্য
হিসেবে গৃহীত হয় (শুধু `=== true` আটকানো)। `main.js` তখন
`#/dashboard`-এ যায়, কিন্তু auth অবস্থা «checking» থাকে
(«লগইন হয়েছে» বার্তা নেই) এবং `checkSession`-এর `/me`
401 দিলে anonymous-এ ফিরে আসে — স্থায়ী ভুয়া লগইন হয় না।
তবু কঠোর করা উচিত: `mfaRequired === false` না হলে
`bad_response`।

### P3-২. base64url আকার-সীমা ও canonical রূপ নেই

৪০ লক্ষ অক্ষরের challenge স্ট্রিং কোনো সীমা ছাড়াই decode
হয় (probe-এ ৩০ লক্ষ বাইট, ~১.২ সেকেন্ড) — ভুয়া/ভাঙা
সার্ভার পর্দা আটকে দিতে পারে (নিজেরই DoS, অন্যের নয়)।
`AR` ও `AQ` একই বাইটে decode হয় (trailing-bit যাচাই
নেই) — সার্ভার hash মেলায় বলে ক্ষতি দেখা যায়নি। রূপান্তরে
দৈর্ঘ্য-সীমা (challenge/user.id/descriptor) বসানো ভালো।

### P3-৩. ছোট ছাড়: STEP_UP alias, transports, login উত্তরের বাড়তি ক্ষেত্র

- `isStepUpRequired` নথিভুক্ত `MFA_REQUIRED` ছাড়াও
  `STEP_UP_REQUIRED` মানে — ভুয়া উত্তরে শুধু step-up
  প্রম্পট দেখায়, ক্ষতি সীমিত; তবু alias সরানো/নথিভুক্ত
  করা উচিত।
- যন্ত্রের `getTransports()` মান হুবহু সার্ভারে যায়
  (probe-এ `"<script>"` সহ) — পর্দায় escape হয়, সার্ভার
  যাচাই করে; তবু পরিচিত তালিকায় ছাঁটা ভালো।
- login-verify-র উত্তর হুবহু caller-কে ফেরত যায় — সার্ভার
  body-তে `token`/`credentialId` ঢোকালে তা ফেরত আসে,
  যদিও `main.js` শুধু `emailVerified` পড়ে, কোথাও
  সংরক্ষণ/প্রদর্শন/লগ হয় না (probe-এ যাচাই)। passkey
  view-এর মতো whitelist করলে এই পথও বন্ধ হয়।

### P3-৪. তালিকার 401-এ পুরোনো authenticated খোলস (source-ভিত্তিক)

`GET /auth/passkeys`-এর 401 hook-exempt বলে সেশন সত্যিই
মরে গেলেও তালিকা-ত্রুটি দেখায়, খোলস authenticated থাকে —
পরের focus/অন্য ডাকের পুনঃযাচাই পর্যন্ত। সাইন-আউট বলে
চালানো হয় না (সৎ), কিন্তু মৃত সেশনে «লগইন আছি» ভাব
থেকে যায়। MFA_REQUIRED-এর সঙ্গে গুলিয়ে না ফেলার মূল
নিয়ম ঠিক আছে; চাইলে তালিকা-401-এ (MFA_REQUIRED নয় এমন)
একবার পুনঃযাচাই যোগ করা যায়। DOM-এ চালিয়ে প্রমাণিত নয়,
source পড়ে বলা।

## ৫. সৎ সীমা / অপ্রমাণিত

- **আসল যন্ত্র/ব্রাউজারে WebAuthn অপ্রমাণিত** — platform
  passkey, security key, মোবাইল, আসল `navigator.credentials`
  আচরণ (rpId/alg/timeout-এ ব্রাউজার ঠিক কী করে) এই
  পরিবেশে চালানো হয়নি; প্রমাণ ভুয়া fetch/credentials ও
  source-pin পর্যন্তই। ব্রাউজার-স্তরে আটকানোর দাবিগুলো
  WebAuthn নিয়মের ভিত্তিতে, মাপা নয়।
- `main.js` DOM-সহ চালানো হয়নি — wiring যাচাই source-pin
  ও বিদ্যমান পরীক্ষার pin পর্যন্ত।
- পুরো web পরীক্ষা-সেট চালানো হয়নি (সমান্তরাল দলের কাজ
  চলছে); শুধু `passkey.test.js` ২৬/২৬ নিজে চালানো।
  Coordinator-কে পুরো-repo গণনা আবার মেলাতে হবে।
- সেশন কুকির httpOnly/SameSite ইত্যাদি সার্ভার-পক্ষের বিষয়,
  এই পর্দা-যাচাইয়ের বাইরে।

## ৬. ফেরতের শর্ত (পুনঃযাচাইয়ের মানদণ্ড)

1. P2-১: options রূপান্তরে UV/residentKey/attestation/alg/
   allowCredentials pin + challenge/user.id ন্যূনতম দৈর্ঘ্য;
   probe-এর ১৭টি বিকৃত-options চেষ্টা পর্দা-স্তরেই আটকাবে
   বা নিরাপদ মানে রূপ নেবে (downgrade যন্ত্রে যাবে না)।
2. P3-১: `mfaRequired !== false` হলে `bad_response`।
3. P3-২/৩: আকার-সীমা, alias সিদ্ধান্ত, transports ছাঁটা,
   login উত্তর whitelist — করা বা লিখিতভাবে মেনে নেওয়া।
4. পুরোনো আক্রমণগুলো (XSS ৩৬, ফাঁস ১৫, rememberMe ১৭,
   বাতিল ৭, storage ৮) পুনঃprobe-এ আগের মতোই আটকানো
   থাকতে হবে; `passkey.test.js` পাস থাকতে হবে।

কোনো কোড বদলানো হয়নি এই যাচাইয়ে। গ্রাহক ০, আয় ০, পাইলট ০।

## ৭. সংশোধন-পরবর্তী পুনঃযাচাই (২০২৬-১২-২১)

Developer-এর দাবি (P2 ও P3 ৪টি বন্ধ) নিজের নতুন adversarial
probe দিয়ে আবার যাচাই করা হয়েছে: আসল `passkey.js`/`api.js`
import করে ভুয়া fetch, ভুয়া `navigator.credentials` ও
`location.hostname` বসিয়ে আক্রমণ; `main.js` source-pin।
কোনো কোড বদলানো হয়নি, push হয়নি, PROGRESS ছোঁয়া হয়নি,
সমান্তরাল ধাপ ৪১–৬৫ দলের ফাইল ছোঁয়া হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

### ৭.১ রায়

**পাস। P1 ০টি, P2 ০টি।** আগের P2-১ ও P3-১ থেকে P3-৪ —
প্রতিটিই বন্ধ প্রমাণিত। নতুন probe: **২১৪ চেষ্টা / ১৯৮
আটকানো / ১৬ খোলা**; খোলা ১৬টির ২টি নিরীহ পর্যবেক্ষণ
(খালি displayName; সর্ব-শূন্য challenge — entropy সার্ভারের
দায়িত্ব, পর্দা বিচার করতে পারে না), বাকি ১৪টি P3-স্তরের
কঠোরীকরণ-নোট (§৭.৩) — কোনোটিতেই ভুয়া লগইন, ভুয়া নিবন্ধন
বা downgrade অনুষ্ঠান যন্ত্র পর্যন্ত পৌঁছায় না। বিদ্যমান
পরীক্ষা নিজে চালানো: `passkey.test.js` **৩২ চলল / ৩২ পাস /
০ ব্যর্থ** (আগে ২৬; pinning-এর ৬টি নতুন)।

| আক্রমণ-শ্রেণি | চেষ্টা | আটকানো | খোলা |
|---|---|---|---|
| login UV downgrade + অনুপস্থিতিতে pin | ৮ | ৮ | ০ |
| allowCredentials ঢোকানো + অনুপস্থিতিতে খালি | ৭ | ৭ | ০ |
| challenge ০/১/১৫/৬৫/১২৮ বাইট + বৈধ ১৬/৩২/৬৪ | ৮ | ৮ | ০ |
| register selection downgrade + অনুপস্থিতিতে pin | ১৫ | ১৫ | ০ |
| attestation direct/indirect/enterprise/ভুল আকার | ৮ | ৮ | ০ |
| alg RS256/স্ট্রিং/মিশ্র/অজানা/দ্বিগুণ | ১৬ | ১৬ | ০ |
| register challenge/user.id সীমা | ৯ | ৯ | ০ |
| rp কৌশল (অন্য ডোমেইন, scheme, port, parent, TLD…) | ৩২ | ২৪ | ৮ |
| timeout ঋণাত্মক/শূন্য/NaN/স্ট্রিং/অতিরিক্ত/ক্ষুদ্র | ২০ | ১৭ | ৩ |
| excludeCredentials descriptor/সংখ্যা/transports | ১৪ | ১৩ | ১ |
| extensions/appid/hints ফেলে দেওয়া | ২ | ২ | ০ |
| user.name/displayName/rp.name সীমা | ৯ | ৭ | ২ |
| base64url canonical/সীমা/৪০ লক্ষ অক্ষর | ১৯ | ১৯ | ০ |
| mfaRequired কঠোর (শুধু `=== false`) | ৯ | ৯ | ০ |
| login উত্তর whitelist + accountId আকার | ৭ | ৬ | ১ |
| api স্তরে options আকার-সীমা | ৮ | ৮ | ০ |
| অনুষ্ঠান end-to-end: downgrade-এ যন্ত্র/verify ডাক ০ | ৯ | ৯ | ০ |
| STEP_UP alias বাতিল | ৩ | ৩ | ০ |
| transports whitelist (যন্ত্র, তালিকা, descriptor) | ৩ | ৩ | ০ |
| credential JSON সীমা | ৩ | ২ | ১ |
| পুরোনো regression (XSS, rememberMe, revoke, storage) | ৪ | ৪ | ০ |
| তালিকা-401 পুনঃযাচাই (source-pin) | ১ | ১ | ০ |
| **মোট** | **২১৪** | **১৯৮** | **১৬** |

### ৭.২ পুরোনো প্রতিটি দাবি: বন্ধ প্রমাণিত

- **P2 UV/residentKey/attestation/alg pin:** দুর্বল মান
  (`discouraged`/`preferred`, `requireResidentKey:false`,
  direct/indirect/enterprise, RS256/স্ট্রিং alg, মিশ্র তালিকা,
  null/সংখ্যা/বস্তু আকার) সব রূপান্তরেই `TypeError`;
  **অনুপস্থিত ক্ষেত্রে দুর্বল মান বসে না** — selection পুরো
  অনুপস্থিত হলেও যন্ত্র পায় residentKey/UV `required` +
  requireResidentKey `true`, attestation অনুপস্থিত হলে
  `none`, login UV অনুপস্থিত হলে `required`। selection-এর
  অজানা চাবি ও `authenticatorAttachment` ছড়িয়ে যায় না
  (নতুন বস্তু বানানো হয়); `extensions` (appid সহ), hints,
  attestationFormats ফেলে দেওয়া হয় — appid-বিভ্রান্তির পথ
  বন্ধ। end-to-end probe-এ ৭টি downgrade অনুষ্ঠানের
  একটিতেও `credentials.create/get` বা verify ডাকা হয়নি
  (ডাক ০/০) — অর্ধেক অবস্থা নেই।
- **allowCredentials খালি:** ঢোকানো descriptor, null, বস্তু,
  স্ট্রিং — সব প্রত্যাখ্যান; অনুপস্থিত হলে যন্ত্র পায় `[]`।
- **challenge ১৬–৬৪ বাইট:** ০/১/১৫/৬৫/১২৮ বাইট দুই
  অনুষ্ঠানেই আটকানো, ১৬/৩২/৬৪ গৃহীত; user.id-ও ১৬–৬৪;
  exclude id ১৬–১০২৩ বাইট, সর্বোচ্চ ২৫৬টি descriptor,
  ভুল type প্রত্যাখ্যান, descriptor transports whitelist।
  api স্তরেও ২২–৮৬ অক্ষরের সীমা — ১-বাইট বা বিশাল
  challenge রূপান্তর পর্যন্তই পৌঁছায় না।
- **rp bare hostname:** scheme/port/path/শেষে বিন্দু/
  underscore/অন্য ডোমেইন/সন্তান-ডোমেইন/নকল-parent
  (`fakeexample.com`, `example.com.evil.com`) সব আটকানো;
  বড় হাতের মান ছোট হাতে রূপ নেয়; parent ডোমেইন
  (`app.example.com` থেকে `example.com`) নকশা অনুযায়ীই
  গৃহীত (§২.১)। বাকি ফাঁক §৭.৩-তে।
- **P3-১ mfaRequired কঠোর:** `true`/`"true"`/১/`"false"`/০/
  null/অনুপস্থিত/বস্তু/তালিকা — ৯টিই `bad_response`;
  accountId অনুপস্থিত/খালি/সংখ্যা/null-ও `bad_response`।
- **P3-২ base64url সীমা+canonical:** `AR`/`AAB` জাতীয়
  non-canonical trailing-bit, padding, ভুল বর্ণমালা সব
  `TypeError`; ৪০ লক্ষ অক্ষরের challenge দৈর্ঘ্য-পরীক্ষায়ই
  দ্রুত (<৫০০ মিলিসেকেন্ড) প্রত্যাখ্যান — আগের ~১.২
  সেকেন্ডের decode-DoS বন্ধ; ডিফল্ট সীমা ১০২৪ বাইট।
- **P3-৩ alias/transports/login whitelist:**
  `STEP_UP_REQUIRED` আর step-up নয় (শুধু `MFA_REQUIRED`);
  যন্ত্রের, তালিকার ও descriptor-এর transports তিন জায়গাতেই
  পরিচিত ৬টির whitelist + dedup (`<script>`/বড়-হাতের/সংখ্যা
  ছাঁটা, `getTransports` ছুড়লেও অনুষ্ঠান ভাঙে না); login
  উত্তরে ঢোকানো `token`/`credentialId`/`publicKey`/
  `challengeToken` caller পর্যন্ত পৌঁছায় না — ফেরত আসে
  শুধু ৪টি ক্ষেত্র, অ-boolean emailVerified ও অ-স্ট্রিং
  expiresAt `null` হয়।
- **P3-৪ তালিকা-401 খোলস:** `main.js` এখন তালিকা-401-এ
  (MFA_REQUIRED বাদে) একবার `handleUnauthorized` পুনঃযাচাই
  করে; `toDisplayError` status/code ধরে রাখে বলে শর্তটি
  সত্যিই কার্যকর (source-pin-এ দুটোই মিলেছে)। DOM-এ
  চালিয়ে প্রমাণিত নয় — আগের মতোই source-ভিত্তিক।
- **Regression:** label/id/transports/labelValue XSS escape,
  rememberMe `"true"`→`false`, `revoked:"true"`→
  `bad_response` ও revoke id encoded, `passkey.js`-তে web
  storage/console ০ — আগের মতোই আটকানো।

### ৭.৩ নতুন P3 নোট (পাস আটকায় না, পরের সুযোগে কঠোর করা যায়)

1. **rp public-suffix/single-label/IP:** `rpId:"com"` বা
   `"co.uk"` (host তার উপ-ডোমেইন হলে), এক-লেবেল
   `"intranet"`, IP `"127.0.0.1"` এবং ৬৪-অক্ষরের লেবেল
   পর্দা পেরিয়ে যায়। ব্রাউজারের registrable-domain নিয়ম
   public-suffix/TLD/অতিরিক্ত লেবেল আটকায় (SecurityError)
   বলে credential তৈরি হয় না; parent-ডোমেইন নকশারই অংশ।
   তবু pin-এর দাবি পুরো করতে অন্তত দুই-লেবেল + লেবেল-প্রতি
   ৬৩ অক্ষর বসানো যায় (localhost ব্যতিক্রম রেখে)।
2. **hostname অজানা হলে rp যাচাই এড়িয়ে যায়:**
   `location.hostname` অনুপস্থিত/খালি/null হলে যেকোনো bare
   hostname (যেমন `evil.com`) গৃহীত হয়। আসল https পর্দায়
   hostname সবসময় থাকে এবং WebAuthn নিজে rpId মেলায়, তাই
   end-to-end পথ নেই; তবু fail-closed (hostname না জানলে
   প্রত্যাখ্যান) বেশি নিরাপদ।
3. **timeout নিম্নসীমা নেই:** ঋণাত্মক/শূন্য/NaN/Infinity/
   স্ট্রিং/null ও ৬০০০০০ মিলিসেকেন্ডের বেশি আটকানো, কিন্তু
   ১ বা ০.৫ মিলিসেকেন্ড এবং পুরো ১০ মিনিট গৃহীত। ক্ষতি
   ব্যবহারযোগ্যতা-মাত্র (ভুয়া সার্ভার নিজের অনুষ্ঠানই
   নষ্ট করে); আসল সীমা সার্ভারের challenge TTL।
   অনুপস্থিত timeout বাদ থাকে (ব্রাউজার ডিফল্ট) — দুর্বল
   মান বসে না।
4. **আকার-সীমার অসঙ্গতি:** `excludeCredentials:null`
   অনুপস্থিত বলে `[]` হয় (অন্য null প্রত্যাখ্যাত) — দ্বৈত
   নিবন্ধন তখন সার্ভারের সীমা/যাচাইয়ে আটকায়। login
   উত্তরের `accountId`-তে দৈর্ঘ্য-সীমা নেই (১০ লক্ষ অক্ষর
   গৃহীত; JSON আগেই parse করা) এবং যন্ত্রের `userHandle`
   বাফারে সীমা নেই (৫০ লক্ষ বাইট encode হয়ে যায়;
   clientDataJSON-এর ১০ লক্ষ বাইটের সীমা আছে)। তিনটিই
   নিজের সার্ভার/যন্ত্রের দেওয়া মান — অন্যের DoS নয়।

### ৭.৪ সৎ সীমা

আসল যন্ত্র/ব্রাউজারে WebAuthn এবারও অপ্রমাণিত — ব্রাউজার
public-suffix/rpId/timeout-এ ঠিক কী করে তা WebAuthn নিয়মের
ভিত্তিতে বলা, মাপা নয়। `main.js` DOM-সহ চালানো হয়নি
(source-pin)। পুরো web পরীক্ষা-সেট চালানো হয়নি (সমান্তরাল
দল চলছে); শুধু `passkey.test.js` ৩২/৩২। Coordinator-কে
পুরো-repo গণনা মেলাতে হবে। কোনো কোড বদলানো হয়নি এই
পুনঃযাচাইয়ে। গ্রাহক ০, আয় ০, পাইলট ০।
