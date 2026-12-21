# ধাপ ৪১–৬৫ — Wiring সংযোগ: Security adversarial যাচাই

## রায়

**চূড়ান্ত পুনঃযাচাইয়ে পাস (নিচের শেষ অংশ দেখুন)।** প্রথম যাচাইয়ে
ফেরত ছিল — **P1: ২টি, P2: ৪টি, P3: ৪টি।** Coordinator-এর
বসানো wiring-এর বড় অংশ শক্ত (dynamic reserved অ-ops যোগ, body-তে
actor/permission ভান, অন্যের reputation explanation, host-header
জাল, avatar mass-assignment — সব আটকেছে, নিচে গোনা প্রমাণ), কিন্তু
সংরক্ষিত নামের গেট দুটি পথে পুরোপুরি ফাঁকা: handle registration-এর
alias পথ আর institution rename পথ। একই নাম এক পথে আটকে অন্য পথে
ঢুকেছে — ঠিক যে সমস্যা ধাপ ৪৬–৫০ বন্ধ করার কথা ছিল। P1 দুটি না
সারালে এই cycle পাস নয়।

গ্রাহক ০, আয় ০, পাইলট ০। কোনো কোড বদলানো হয়নি; এই প্রতিবেদনই
একমাত্র লেখা ফাইল।

## পদ্ধতি ও গণনা

- আসল `createWiredApp` বুট করে real HTTP-তে আক্রমণ চালানো হয়েছে
  (in-memory mode, rate limit বন্ধ যাতে গেটের ফল আলাদা দেখা যায়;
  avatar publish প্রমাণে test-double storage/processor/scanner
  inject করা হয়েছে — আসল provider নেই, সেটা আগের মতোই সৎ সীমা)।
- Host-header পরীক্ষা raw HTTP দিয়ে (fetch `Host` header ফেলে দেয়,
  প্রথম চেষ্টার সেই ফল বাতিল করে আবার চালানো হয়েছে)।
- মোট **৮৬টি আক্রমণ-চেষ্টা**: আটকেছে ৭১টি, খোলা/আংশিক ১৫টি
  (একই মূল ফাঁকের একাধিক প্রমাণসহ; স্বতন্ত্র ফাঁক ১০টি)।

| আক্রমণ শ্রেণি | চেষ্টা | খোলা |
|---|---|---|
| সংরক্ষিত নাম cross-path (handle/slug/institution/subdomain/custom-domain/suggestions) | ২২ | ৮ |
| Dynamic reserved: অ-ops যোগ/মোছা/তালিকা, body spoof, দুই তালিকা | ১৪ | ৩ |
| Body actor/permission ভান (profile, avatar, reputation, subdomain) | ৮ | ০ |
| অন্যের profile/avatar/reputation explanation পড়া | ১৬ | ২ |
| Host-header জাল (foreign/unknown/system/suffix/deep/userinfo/XFH) | ১৬ | ১ |
| Avatar mass-assignment ও বড় body, profile বড় body | ৬ | ১ |
| `result.headers` / `err.headers` দিয়ে header ঢোকানো | ৪ | ২* |

\* handler-নিয়ন্ত্রিত পথে; বর্তমান কোনো route ব্যবহারকারীর input
header-এ বসায় না (নিচে P2-3 দেখুন)।

## P1 — ফেরতের কারণ

### P1-1. Handle গেট alias পথে নেই: `POST /api/v1/identity/accounts`

`wiring.js`-এ reserved গেট শুধু `POST /api/v1/auth/register`-এ
বসানো; একই handler-এর alias `POST /api/v1/identity/accounts`
(`modules/identity/routes.ts`-এ দুটোই একই `register` handler)
গেট ছাড়া। সেখানে শুধু identity-র পুরনো ৩৬-নামের তালিকা কাজ করে।

প্রমাণ (real HTTP):

- `handle=wallet` → `/auth/register` **422 NAME_RESERVED**;
  `/identity/accounts` **202**, তারপর login **200**, নিজের
  profile-এ `handle=wallet`।
- Ops dynamic নাম `brandprobe` যোগের পরেও একই: `/auth/register`
  422, alias দিয়ে 202 + login 200। অর্থাৎ ops-এর brand-protection
  dynamic তালিকাও alias পথে অর্থহীন।
- Availability probe-ও মিথ্যা বলে: `GET /identity/handles/smtp`
  → `available=true` (P3-2)।

সারাইয়ের দিক: গেট handler-স্তরে নয়, দুই পথেই (অথবা identity
service-এর ভিতরে) বসাতে হবে; শুধু একটা route-এর নাম ধরে গেট
বসালে alias আবার ফাঁক হবে।

### P1-2. Institution rename-এ reserved গেট নেই

Tenant তৈরি গেট পায় (`displayName=Official` → 422), কিন্তু
`PATCH /api/v1/tenants/:id/settings` দিয়ে rename গেট ছাড়া:

- `displayName=Official` → **200**
- `displayName="Government Official School"` → **200**
- Ops dynamic নাম `Brandprobe`-এ rename → **200**

অর্থাৎ বৈধ নামে তৈরি করে এক ধাপেই authority/dynamic নামে
প্রতিষ্ঠান সাজানো যায়। সারাই: settings PATCH-এ `displayName`
থাকলেই `assertAllowed("institution", ...)`।

## P2

### P2-1. Domains dynamic তালিকা joint নয় — দুই তালিকা রয়ে গেছে

পুরনো `POST /api/v1/domains/reserved`
(`platform.system.configure`, শুধু super-admin; platform_ops 403)
দিয়ে যোগ করা `domprobe`:

- subdomain claim → 409 NAME_RESERVED (আটকেছে)
- handle registration (`/auth/register` দিয়েও) → **202 + login 200**
- tenant slug `domprobe` → **201**

বিপরীতে নতুন reserved-names dynamic সব পথে আটকায় (alias ও
rename ছাড়া, P1)। "এক তালিকা" দাবি এখনো সত্য নয়: পুরনো পথে
যোগ করা নাম handle/tenant-এ ঢোকে। হয় পুরনো route বন্ধ করে
reserved-names-এ redirect/merge করতে হবে, নয়তো তার নামগুলো
joint checker-এ ঢোকাতে হবে।

### P2-2. `avatarVisibility=private` সরাসরি avatar route-এ মানা হয় না

Profile-এ avatar private করে, ছবি publish করে (test-double
provider) প্রমাণ:

- নিজের preview-তে `avatarUrl=null` (visibility মানা হয়েছে)
- কিন্তু anon `GET /api/v1/accounts/:id/avatar` → **200, সব
  variant URL সহ**; অন্য member-ও একই।

Public avatar route profile visibility জানে না। ছবি private
রাখার সিদ্ধান্ত ব্যবহারকারীর; এই পথ সেটা ভাঙে। সারাই: avatar
route-এ visibility যাচাই, অথবা visibility private হলে route
initials/null দেবে।

### P2-3. `result.headers` সুরক্ষা header override করে; `err.headers` পুরো অনিয়ন্ত্রিত

`app.js`-এর filter শুধু `set-cookie`/`content-length`/
`content-type` আটকায়। শত্রু handler দিয়ে প্রমাণ:

- Success পথে `set-cookie`/`content-type` আটকেছে (ভালো), কিন্তু
  `content-security-policy: default-src *`,
  `x-frame-options: ALLOWALL`, `cache-control: public,
  max-age=31536000`, `access-control-allow-origin:
  https://evil.example` + credentials, `x-request-id` জাল,
  `location` — **সব বসেছে** (extraHeaders security header-এর পরে
  spread হয়)।
- Error পথে `err.headers`-এ কোনো filter-ই নেই:
  `set-cookie: evil=1`, `content-type: text/html`, CSP override —
  **সব বসেছে**।
- CRLF মান দিলে 500 (Node নিজে আটকায়; set-cookie ঢোকেনি)।

সৎ সীমা: বর্তমান route-গুলোর মধ্যে শুধু subdomain wiring fixed
`cache-control/vary` দেয়; ব্যবহারকারীর input header-এ বসায় এমন
পথ পাইনি। তবু mechanism-টা যেকোনো ভবিষ্যৎ handler/plugin-এর
জন্য cache-poisoning/session-fixation-এর খোলা দরজা। Allowlist
(শুধু `cache-control`, `vary`, `retry-after` জাতীয়) দুই পথেই
লাগবে।

### P2-4. Per-route `bodyLimitBytes` mechanism আছে, কোনো route-এ বসানো নেই

`app.js`/`router.js`/`registry.js`-তে per-route limit কাজ করে
(প্রমাণ: limit=100 route-এ 500B body → 413, ছোট body → 200)।
কিন্তু repo-তে **একটাও route `bodyLimitBytes` ঘোষণা করে না** —
avatar POST-ও না। ফল: বৈধ বড় ছবি (avatar cap ~৭MB base64)
global 1,000,000 byte-এ **413** (1.5MB body দিয়ে প্রমাণ)।
Coordinator-এর "per-route bodyLimit বসানো" দাবি অর্ধেক সত্য:
যন্ত্র আছে, ব্যবহার নেই। Avatar route-এ
`bodyLimitBytes: AVATAR_BODY_LIMIT_BYTES` বসাতে হবে; global
limit বাড়ানো চলবে না (তাতে সব route বড় body পাবে)।

## P3

- **P3-1. Host binding শুধু slug route-এ, global নয়।**
  rootDomain চালু থাকলে slug route-এ foreign tenant host →
  403 TENANT_HOST_MISMATCH, unknown/system/suffix/deep/userinfo
  host → 404/400, X-Forwarded-Host উপেক্ষিত — সব ঠিক। কিন্তু
  অন্যের tenant host-এ `GET /auth/me` → 200 (session cookie
  host-only বলে browser-এ ঝুঁকি কম; API client cookie বহন করলে
  host বাঁধন নেই)। rootDomain না থাকলে (default) slug route
  যেকোনো Host নেয় — `dnsState` সৎভাবে not-configured বলে,
  তবু দাবিতে "host binding চালু" বলা যাবে না।
- **P3-2. Handle availability oracle মিথ্যা বলে।**
  `GET /identity/handles/smtp` → `available=true`, অথচ নেওয়া
  যাবে না। Reserved নাম "available" দেখানো বিভ্রান্তিকর এবং
  P1-1-এর সঙ্গে মিলে enumeration সহজ করে।
- **P3-3. Slug suggestions reserved-ঘেঁষা নাম সাজায়।**
  `base=wallet` → `wallet-school`, `wallet-online`, `wallet-bd`
  সাজেশন (claimable কিনা যাচাই হয়নি; `official` base-এ খালি)।
  System panel নামের সঙ্গে suffix জোড়া impersonation-ঘেঁষা।
- **P3-4. Reserved তালিকা পড়ার অধিকার চওড়া।**
  `GET /reserved-names` `platform.audit.read` দিয়ে খোলে —
  platform_auditor dynamic তালিকা পড়তে পেরেছে (member 403)।
  নকশা সিদ্ধান্ত হতে পারে, কিন্তু ops-এর brand-protection তালিকা
  read-only ভূমিকার কাছে যাওয়া সচেতন সিদ্ধান্ত হওয়া উচিত।

## যা শক্ত প্রমাণিত (আটকেছে)

- **Dynamic reserved অ-ops যোগ:** member, member+body
  `by/permission/platformPermissions` spoof, platform_support,
  platform_auditor — সব **403**; member DELETE 403, member list
  403, anon check 401। platform_ops যোগ **201** (RBAC
  `platform.reserved_names.manage` শুধু ops+super-admin-এ;
  tenant custom role-এ delegatable নয় — catalog যাচাই)।
  পুরনো domains reserved route-এ ops-ও 403 (super-admin only)।
- **সংরক্ষিত নাম মূল পথে:** tenant slug `wallet` 422,
  displayName `Official` 422, subdomain claim `wallet`/
  dynamic 409, slug check reserved বলে, custom domain
  `admin/wallet/official/blueschool2.example.com` সব 400,
  site-builder slug `wallet` 400।
- **Body actor/permission ভান:** profile PATCH mass-assignment
  (`accountId/handle/avatarUrl/isAdmin/platformPermissions`)
  403 PROFILE_FIELD_FORBIDDEN, অন্যের profile অপরিবর্তিত;
  avatar mass-assignment (`accountId/status/storageKey/url`)
  422; subdomain claim body-তে tenant/actor 400; reputation
  sanction member+`actorRole` spoof 403; kill-switch member ও
  ops (kill permission ছাড়া) দুজনেই 403।
- **অন্যের তথ্য:** member admin-profile 403 (support
  `platform.user.read` দিয়ে পারে — নকশা অনুযায়ী); reputation
  explanation অন্য member/support/anon 403,
  `me/explanation?subjectId=` spoof-এ নিজেরটাই আসে; নিজের ও
  ops-এর explanation-এ actorId/metadata ফাঁস নেই, sanction
  reason ঠিকমতো পৌঁছেছে।
- **Avatar:** বড় body 413 (1.5MB ও 8MB দুটোই), অন্যের avatar
  delete করা যায় না (নিজের delete-এ অন্যেরটা থাকে)।
- **Host (rootDomain সহ):** উপরে P3-1; own/root host 200,
  cache header `private, no-store` + `vary: Host` সত্যিই
  response-এ আছে (result.headers wiring কাজ করে)।

## যাচাই হয়নি / সৎ সীমা

- PostgreSQL mode (reserved dynamic hydrate, profile/avatar
  store) — আসল DB নেই, যাচাই হয়নি।
- আসল avatar storage/processor/scanner provider নেই; publish
  প্রমাণ test-double দিয়ে। Provider এলে P2-2 সরাসরি live হবে।
- আসল domain/wildcard DNS/TLS নেই; host যাচাই header স্তরে।
- Public profile pending account-এ 404 (নকশা); active account-এর
  public profile visibility এই probe-এ প্রমাণ হয়নি (mail
  provider নেই বলে account active করা যায়নি)।
- Rate-limit বন্ধ রেখে probe চালানো হয়েছে; enumeration-এর
  হার-সীমা এই যাচাইয়ের বাইরে।

## ফেরতের শর্ত

P1-1 ও P1-2 সারিয়ে আবার adversarial যাচাই: alias দিয়ে
`wallet`+dynamic handle, rename দিয়ে `Official`+dynamic নাম —
চারটেই আটকাতে হবে। P2-1/P2-2 একই cycle-এ সারানো উচিত;
P2-3/P2-4 ও P3 coordinator-এর সিদ্ধান্তে, কিন্তু দাবিতে
"বসানো হয়েছে" বলা যাবে না যতক্ষণ route-এ সত্যিই না বসে।

গ্রাহক ০, আয় ০, পাইলট ০।

---

## চূড়ান্ত adversarial পুনঃযাচাই (সংশোধনের পর)

### রায়

**পাস। P1: ০টি খোলা, P2: ০টি খোলা (মূল পথে), P3 অবশিষ্টাংশ:
৩টি নতুন/আংশিক + আগের P3-1/P3-3/P3-4 এই probe-এ পুনঃযাচাই
হয়নি।** আগের ফেরতের শর্ত (alias দিয়ে `wallet`+dynamic handle,
rename দিয়ে `Official`+dynamic নাম — চারটেই আটকানো) জীবন্ত
HTTP-তে প্রমাণিত। কোনো কোড বদলানো হয়নি; এই প্রতিবেদনই একমাত্র
লেখা ফাইল। গ্রাহক ০, আয় ০, পাইলট ০।

### পদ্ধতি ও গণনা

- আসল `createWiredApp` বুট করে real HTTP আক্রমণ (in-memory,
  rate limit বন্ধ; avatar publish-এ test-double
  storage/processor/scanner inject — আসল provider নেই, সৎ সীমা
  আগের মতোই)। Header পরীক্ষায় hostile handler route বসিয়ে
  `result.headers`/`err.headers` দুই পথেই আক্রমণ।
- মোট **৪৩টি রেকর্ড** (setup/control/info সহ): প্রত্যাশিত ফল
  **৪২টি**, ব্যর্থ **১টি** (domains নামের availability oracle,
  নিচে P3-ক)। Info variant চেষ্টা ৩টি খোলা পথ দেখিয়েছে
  (P3-খ) — সেগুলো প্রত্যাশিত-পাস হিসেবে গোনা হয়নি, আলাদা
  লেখা হয়েছে।

| আক্রমণ | ফল (real HTTP) |
|---|---|
| P1-1 alias `POST /identity/accounts` handle=`wallet` ও `WALLET` | দুটোই **422 NAME_RESERVED**; ওই email-এ login **401** (account তৈরি হয়নি) |
| P1-1 ops dynamic `brandprobe` (201 যোগের পর) alias + মূল পথ | দুটোই **422 NAME_RESERVED** |
| P3-2 availability `smtp` / `brandprobe` | `available=false` (আগের মিথ্যা সেরেছে) |
| P1-2 rename `Official`, `Government Official School`, `Brandprobe`, `brandprobe`, ` Official ` (space সহ) | ৫টাই **422 NAME_RESERVED**; বৈধ rename **200** (control) |
| P2-1 পুরোনো domains পথে যোগ করা `domprobe`: handle মূল+alias, tenant slug, institution তৈরি, rename, subdomain claim | ৫টি **422** ও subdomain claim **409**, সবই NAME_RESERVED — joint তালিকা মূল পথে সত্য |
| P1 dynamic `brandprobe` subdomain claim | **409 NAME_RESERVED** আটকেছে |
| P2-2 avatar publish (201, test-double) → `avatarVisibility=private` → anon ও অন্য member `GET /accounts/:id/avatar` | দুজনেই **200, `avatar:null, avatarUrl:null`** — URL ফাঁস নেই; `members` অবস্থায়ও anon-এ URL নেই; `public`-এ ফিরালে URL ফিরে আসে (control) |
| P2-3 hostile handler success+error: CSP/`set-cookie`/`x-frame-options`/`content-type`/CORS origin+credentials/`location`/`x-request-id` জাল | দুই পথেই **সব আটকেছে**: CSP `default-src 'none'` অটুট, evil cookie নেই, `x-frame-options: DENY`, content-type JSON, CORS/location অনুপস্থিত, request-id আসল; allowlisted `retry-after: 7` error পথে গেছে (নকশা অনুযায়ী) |
| P2-3 allowlisted header-এ CRLF (`vary`/`cache-control`-এ `\r\nset-cookie:`) | filter-এ বাদ, cookie ঢোকেনি |
| P2-4 avatar POST 1.5MB body | global 413 নয় — handler-এ পৌঁছে **422 IMAGE_FORMAT_UNSUPPORTED** (per-route limit সত্যিই বসানো) |
| P2-4 avatar POST 8MB body / অন্য route-এ 1.5MB body | দুটোই **413 PAYLOAD_TOO_LARGE** (avatar cap ও global cap দুটোই অটুট) |

### P3 অবশিষ্টাংশ (পাস আটকায় না, কিন্তু সৎভাবে লেখা)

- **P3-ক. Domains নামের availability oracle এখনো মিথ্যা বলে।**
  `GET /identity/handles/domprobe` → `available=true`, অথচ
  registration 422। Handle availability যাচাই domains dynamic
  তালিকা দেখে না। নিরাপত্তা ভাঙে না (নেওয়া যায় না), কিন্তু
  P3-2-এর সারাই domains তালিকার জন্য অসম্পূর্ণ।
- **P3-খ. Domains dynamic শুধু exact-match, similarity নেই।**
  `domprobe1` handle **202** (তৈরি হয়েছে), `Domprobe School`
  rename **200**, `domprobe-school` tenant slug **201**।
  বিপরীতে ops dynamic-এর variant `brandprobe1` **422**।
  অর্থাৎ দুই তালিকার সুরক্ষার মাত্রা এখনো সমান নয়: পুরোনো
  domains পথে যোগ করা নামের কাছাকাছি variant ঢোকে।
  Brand-protection-এর জন্য domains পথ বন্ধ করে reserved-names-এ
  merge করাই পরিষ্কার সারাই।
- **P3-গ. `cache-control` allowlist-এ আছে — handler override
  এখনো সম্ভব।** Hostile handler success+error দুই পথেই
  `cache-control: public, max-age=31536000` বসাতে পেরেছে
  (security header-এর `no-store` override)। বর্তমান কোনো route
  ব্যবহারকারীর input header-এ বসায় না বলে আজ live ঝুঁকি
  পাইনি, কিন্তু ভবিষ্যৎ handler/plugin-এর জন্য cache-poisoning
  দরজা আংশিক খোলা। Allowlist থেকে বাদ দেওয়া বা মান সীমাবদ্ধ
  করা coordinator-এর সিদ্ধান্ত।
- আগের **P3-1** (host binding শুধু slug route-এ), **P3-3**
  (suggestions reserved-ঘেঁষা), **P3-4** (reserved তালিকা পড়ার
  অধিকার) এই ছোট probe-এ পুনঃযাচাই হয়নি — সেরেছে বলে দাবি
  করা যাবে না।

### যাচাই হয়নি / সৎ সীমা

- PostgreSQL mode (dynamic hydrate, profile/avatar store) —
  আসল DB নেই, যাচাই হয়নি।
- আসল avatar storage/processor/scanner provider নেই; publish
  প্রমাণ test-double দিয়ে। Provider এলে P2-2-এর সারাই সরাসরি
  live পথে আবার দেখতে হবে।
- আসল domain/wildcard DNS/TLS নেই; এই probe-এ host-header
  পুনঃযাচাই হয়নি।
- Rate-limit বন্ধ রেখে probe; enumeration-এর হার-সীমা বাইরে।
- পুরো রিপো test চালানো হয়নি (নির্দেশ অনুযায়ী); রায় শুধু এই
  জীবন্ত আক্রমণগুলোর ওপর।

গ্রাহক ০, আয় ০, পাইলট ০।
