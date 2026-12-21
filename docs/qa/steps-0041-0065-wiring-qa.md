# ধাপ ৪১–৬৫ wiring সংযোগ — QA প্রতিবেদন

পরিধি: coordinator-এর বসানো পাঁচটি wiring জীবন্ত পথে যাচাই —
(১) subdomain route পুরোনো slug handler বদলি (`infra-wiring.js`),
(২) reserved-names গেট tenant তৈরি + handle নিবন্ধন + routes,
(৩) profile route বদলি + avatar routes (identity module),
(৪) reputation explanation + actorRole/reason (`platform-wiring.js`),
(৫) `app.js`-এ per-route bodyLimit ও result.headers,
সঙ্গে RBAC catalog-এ `platform.reserved_names.manage`।
QA কোনো কোড বদলায়নি; এই প্রতিবেদনই একমাত্র লেখা ফাইল।

গ্রাহক ০, আয় ০, পাইলট ০। DNS, PostgreSQL বা কোনো provider-এর
জীবন্ত প্রমাণ এখানে দাবি করা হয়নি; সব probe in-memory mode-এ
আসল HTTP সার্ভার বসিয়ে চালানো।

## রায়: পাস নয় — Architect-এর কাছে ফেরত

একটি P1 ও দুটি P2 ত্রুটি পাওয়া গেছে। P1 ঠিক না হলে ধাপ ৪৬–৫০-এর
reserved-names গেট সম্পূর্ণ বলা যায় না।

> হালনাগাদ: coordinator-এর সংশোধনের পর চূড়ান্ত পুনঃযাচাইয়ে
> ২৭/২৭ পাস — নতুন রায় **পাস**। বিস্তারিত নিচে
> "চূড়ান্ত পুনঃযাচাই" অংশে; উপরের মূল ফল ইতিহাস হিসেবে রাখা।

### P1 — বিকল্প নিবন্ধন পথে reserved-names গেট বাইপাস

`wiring.js` গেট বসিয়েছে শুধু `POST /api/v1/auth/register` key-তে।
একই register handler-এর দ্বিতীয় পথ `POST /api/v1/identity/accounts`-এ
গেট নেই। জীবন্ত প্রমাণ:

- ops dynamic নাম `qabrand65` যোগ করার পর `/auth/register`-এ
  handle `qabrand65` → 422 `NAME_RESERVED`, কিন্তু
  `/identity/accounts`-এ একই handle → **202 accepted**, এবং সেই
  অ্যাকাউন্টে login → **200** (অ্যাকাউন্ট সত্যিই তৈরি হয়েছে,
  শুধু uniform acceptance নয়)।
- catalog-এর নাম `wallet`-ও একইভাবে বাইপাস: `/auth/register`
  → 422 `NAME_RESERVED`, `/identity/accounts` → 202 accepted।
- পুরোনো identity তালিকার নাম (`admin`) দ্বিতীয় পথেও আটকায়
  (422 `HANDLE_RESERVED`) — তাই বাইপাসটা dynamic নাম ও নতুন
  catalog-এর নামগুলোর ক্ষেত্রে, ঠিক যেগুলোর জন্য যৌথ গেট বানানো।

ঠিক করার দিক: গেট দুটি key-তেই বসানো, অথবা আরও ভালো — shared
register handler/service স্তরে, যাতে ভবিষ্যতের তৃতীয় পথেও ফাঁক
না থাকে।

### P2 — avatar route-এ per-route bodyLimit ঘোষণা নেই

`app.js`/`router.js`/`registry.js`-এ per-route bodyLimit-এর
ব্যবস্থা আছে, কিন্তু জীবন্ত কোনো route-ই তা ঘোষণা করে না
(grep-এ ঘোষণা ০টি)। avatar POST route-ও `bodyLimitBytes` দেয় না,
তাই app-এর default ১,০০০,০০০ byte সীমাই প্রযোজ্য হয়:

- বৈধ সীমার ভেতরের ১.২ MB body (avatar নীতি: ৫ MiB ছবি,
  base64-সহ প্রায় ৭ MB) পাঠালে handler-এ পৌঁছানোর আগেই
  **413 `PAYLOAD_TOO_LARGE`** — অর্থাৎ প্রায় ৭৫০ KB-র বড়
  বৈধ ছবি কখনোই upload হতে পারবে না, provider থাকলেও।
- অন্য route-এ ১.২ MB body-ও 413 — default সীমা শিথিল হয়নি,
  সেটা ঠিক আছে।

ঠিক করার দিক: avatar POST route-এ
`bodyLimitBytes: AVATAR_BODY_LIMIT_BYTES` ঘোষণা করা।

### P2 — global host binding বসানো হয়নি

`wiring-steps-0041-0045.js`-এর mounting contract-এর ৪ নম্বর শর্ত
(প্রতি request-এ `resolveHost(ctx)`, session-tenant ≠ host-tenant
হলে 403 `TENANT_HOST_MISMATCH`) জীবন্ত পথে নেই; host binding
শুধু slug route-গুলোতে। জীবন্ত প্রমাণ: tenant A-র session cookie
tenant B-র দাবি-করা host-এ (`qa-other-brand.example.com`) পাঠিয়ে
`GET /api/v1/domains/custom` → **200**, A-র তথ্যই পরিবেশিত হয়েছে।
`cache-control: no-store` ছিল, কিন্তু `vary: Host` ছিল না।

প্রশমন: session cookie host-only (`__Host-`), তাই সাধারণ browser
অন্য subdomain-এ cookie পাঠায় না — সেজন্য P1 নয়, P2। তবু
contract-এর শর্ত অপূর্ণ, হয় বসাতে হবে নয়তো contract সংশোধন
করে সিদ্ধান্ত লিখতে হবে।

### P3 — result.headers filter-এর পরিধি (কঠোরকরণ পরামর্শ)

`app.js` result.headers থেকে শুধু `set-cookie`, `content-length`,
`content-type` আটকায়; handler চাইলে `x-request-id`, CORS বা
ratelimit header override করতে পারে। বর্তমানে কোনো handler
user-input header-এ প্রতিফলিত করে না (grep-এ পাওয়া যায়নি),
তাই এটি সক্রিয় ত্রুটি নয় — allowlist করলে ভবিষ্যৎ ঝুঁকি কমে।

## যা পাস করেছে (গোনা প্রমাণ)

জীবন্ত HTTP probe: আসল wired সার্ভার (`createWiredApp`,
in-memory, rootDomain `example.com`), মোট **৪৬টি check-এর
৪৩টি পাস, ৩টি ব্যর্থ** (উপরের P1/P2/P2)।

### Reserved-names গেট (৪৬–৫০)

- handle `admin`, `Admin` (case বদলেও), `support` নিবন্ধন →
  422 `NAME_RESERVED` (৩/৩)।
- tenant slug `admin` → 422 `NAME_RESERVED`; প্রতিষ্ঠানের
  authority নাম `Official Support` → 422 `NAME_RESERVED`।
  (শুধু `Admin` displayName গৃহীত — নকশা অনুযায়ী descriptive
  নাম বৈধ, ত্রুটি নয়।)
- বৈধ নিবন্ধন + login + tenant তৈরি → 201, slug ঠিকমতো।
- dynamic routes: non-ops POST → 403, anon → অস্বীকৃত,
  ops POST → 201; তারপর সেই নাম subdomain check-এ `reserved`,
  handle নিবন্ধনে 422, tenant slug-এ 422 (যৌথ তালিকা সত্যিই
  তিন জায়গায় কাজ করে); non-ops DELETE → 403।
- RBAC catalog-এ `platform.reserved_names.manage` আছে,
  `sensitive: true`, `delegatable: false`।

### Subdomain route বদলি (৪১–৪৫)

- `infra-wiring.js`/`wiring.js`-এ পুরোনো `claimSlug`/`checkSlug`/
  `renameSlug`/`releaseSlug`/`suggestSlugs`/`getTenantSlug`
  ডাকের কোনো চিহ্ন নেই (grep ০); সার্ভার duplicate route ছাড়াই
  উঠেছে।
- check: বৈধ slug `available`, `admin` → `reserved`;
  reserved slug claim → 409 `NAME_RESERVED`;
  বৈধ claim → 201, `fqdn` ঠিক, `dnsState:
  wildcard_dns_unproven`, `servableViaDns: false` — DNS নিয়ে
  ভুয়া দাবি নেই।
- result.headers জীবন্ত: `cache-control: private, no-store` ও
  `vary: Host` উত্তরে সত্যিই এসেছে, `x-request-id`-ও আছে।

### Profile বদলি + avatar (৫১–৬০)

- নিজের profile → 200, email/phone/dateOfBirth নেই;
  visibility/version/publicPreview আছে (নতুন route-এর আকার)।
- pending-verification অ্যাকাউন্টের public profile anon-এ →
  404 `PROFILE_NOT_FOUND` (অজানা handle-এর মতোই, তথ্য ফাঁস নেই)।
  host-পক্ষে অ্যাকাউন্ট active করে (repo injection — provider
  প্রমাণ নয়) public profile → 200, email/accountId/private
  locale নেই, public bio আছে।
- PATCH-এ `avatarUrl` → 403 `PROFILE_FIELD_FORBIDDEN`;
  admin profile anon ও non-ops দুজনেই অস্বীকৃত (non-ops 403)।
- avatar upload (provider নেই) → সৎ **503
  `blocked_scan_pending`**, `published: false` — ভুয়া publish নয়।

### Reputation explanation + actorRole/reason (৬১–৬৫)

- reason ছাড়া sanction → 400 `INVALID_EVENT`;
  member-এর sanction → 403; ops-এর reason-সহ sanction → 201।
- subject-এর নিজের explanation → 200, reason দেখা যায়;
  `actorId`/`referenceId`/`metadata` নেই, ops-এর accountId
  ফাঁস হয়নি।
- অন্য user-এর subject-explanation → 403; anon → 401;
  ops-এর subject-explanation → 200, তবু sanitized।
- member moderate → 403; member kill-switch → 403
  (actorRole/gate জীবন্ত পথে কাজ করে)।

## পরীক্ষা চালানোর গণনা

| Suite | ফল |
| --- | --- |
| Wiring পরীক্ষা ৭ ফাইল (`wiring-steps-0041-0045` … `0061-0065`, `infra-wiring`, `platform-wiring`) | ৮১/৮১ পাস |
| পুরো রিপো `npm test` | **২৪৯৪/২৪৯৪ পাস**, ০ ব্যর্থ, ০ skipped |
| QA জীবন্ত HTTP probe (নিজে লেখা, repo-র বাইরে `/tmp`-তে) | ৪৩/৪৬ পাস, ৩ ব্যর্থ (P1+P2+P2) |

লক্ষণীয়: পুরো রিপো ২৪৯৪/২৪৯৪ পাস হলেও উপরের তিনটি ত্রুটি
ধরা পড়েনি — বিদ্যমান পরীক্ষায় বিকল্প নিবন্ধন পথে dynamic নাম,
avatar-এর বড় বৈধ body, আর global host mismatch-এর কোনো
case নেই। ঠিক করার সময় এই তিনটি case পরীক্ষায় যোগ করা উচিত।

## সৎ সীমা

- সবকিছু in-memory; PostgreSQL, আসল DNS/TLS, storage/scanner/
  processor/mail provider — কোনোটাই জীবন্ত প্রমাণিত নয়।
- avatar publish, subdomain-এর DNS servability, email
  verification — provider না থাকায় blocked/unproven অবস্থাই
  সৎ উত্তর, এবং সার্ভার সেটাই দিচ্ছে।
- গ্রাহক ০, আয় ০, পাইলট ০।

## চূড়ান্ত পুনঃযাচাই (coordinator সংশোধনের পর)

আসল wired সার্ভার (`createWiredApp`, in-memory, rootDomain
`example.com`) বুট করে নিজে লেখা জীবন্ত HTTP probe চালানো হয়েছে
(repo-র বাইরে `/tmp`-তে)। **মোট ২৭টি check-এর ২৭টিই পাস,
০ ব্যর্থ।** পুরো রিপো test এই পুনঃযাচাইয়ে চালানো হয়নি
(coordinator চালাচ্ছে)।

### আগের তিনটি ত্রুটি — এখন ঠিক

- **P1 alias পথে reserved গেট:** ops dynamic নাম `qabrand65x`
  যোগ (201) করার পর `POST /api/v1/identity/accounts`-এ সেই handle
  → 422 `NAME_RESERVED`; catalog নাম `wallet` একই পথে → 422
  `NAME_RESERVED`; `admin` → 422; `/auth/register`-এ dynamic নাম
  → 422। dynamic নামে অ্যাকাউন্ট তৈরি হয়নি — সেই email-এ login
  → 401।
- **P2 avatar bodyLimit:** বৈধ ৬৪×৬৪ PNG, প্রায় ১.২ MB base64 body
  (default ১,০০০,০০০ byte সীমার উপরে) `POST /api/v1/profile/avatar`-এ
  → 413 নয়, সৎ **503 `blocked_scan_pending`**, `published: false`
  (provider নেই)। অন্য route-এ (`POST /api/v1/tenants`) ১.২ MB body
  → 413 `PAYLOAD_TOO_LARGE` — default সীমা শিথিল হয়নি; 413-এর পর
  সার্ভার জীবিত (`GET /health` → 200)।
- **P2 global host binding:** tenant `qa65school`-এর session অন্য
  tenant-এর দাবি-করা host `qa65other.example.com`-এ
  `GET /api/v1/domains/custom` → **403 `TENANT_HOST_MISMATCH`**;
  নিজের host `qa65school.example.com`-এ একই অনুরোধ → 200।

### Spot-check (আগে পাস করা মূল পথ)

- reserved handle `admin` → 422 `NAME_RESERVED`; tenant slug
  `admin` → 422 `NAME_RESERVED`; বৈধ tenant তৈরি → 201।
- subdomain check: বৈধ slug `available`, `admin` → `reserved`;
  reserved slug claim → 409 `NAME_RESERVED`; বৈধ claim → 201,
  `fqdn: qa65school.example.com`, `dnsState:
  wildcard_dns_unproven`, `servableViaDns: false`।
- নিজের profile → 200, email ফাঁস নেই; PATCH-এ `avatarUrl` →
  403 `PROFILE_FIELD_FORBIDDEN`।
- reputation: reason ছাড়া sanction → 400 `INVALID_EVENT`;
  ops-এর reason-সহ sanction → 201; subject-এর নিজের explanation
  → 200, reason দেখা যায়, ops-এর accountId ফাঁস হয়নি;
  অন্য user-এর subject-explanation → 403।

### নতুন রায়: পাস

P1 ও দুটি P2-ই জীবন্ত পথে ঠিক প্রমাণিত; spot-check-এ কোনো
regression পাওয়া যায়নি। P3 (result.headers allowlist পরামর্শ)
অপরিবর্তিত — সক্রিয় ত্রুটি নয়, কঠোরকরণ পরামর্শ হিসেবেই থাকে।

### সৎ সীমা (অপরিবর্তিত)

সব probe in-memory; PostgreSQL, আসল DNS/TLS, storage/scanner/
processor/mail provider জীবন্ত প্রমাণিত নয়। avatar publish ও
subdomain DNS servability provider/DNS ছাড়া blocked/unproven —
সার্ভার সেটাই সৎভাবে বলছে। গ্রাহক ০, আয় ০, পাইলট ০।
