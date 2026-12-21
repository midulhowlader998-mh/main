# ধাপ ৪১–৪৫ — সাবডোমেইন: Architect নকশা

## পরিধি ও সীমানা

প্রতিটি ভাড়াটের নিজস্ব প্ল্যাটফর্ম সাবডোমেইন দাবি, অনন্যতা, হোস্ট দেখে
সঠিক ভাড়াটে প্রসঙ্গ বসানো, ঠিকানা বদলালে পুরোনো ঠিকানার আচরণ —
এই বিষয়ের কাজ। নিজস্ব ক্রয়কৃত ডোমেইন, DNS পরিচালনা, wildcard
সার্টিফিকেট এখানে নয়; সেগুলো মালিক/সরবরাহকারীর সিদ্ধান্তসাপেক্ষ
আলাদা কাজ। সংরক্ষিত নামের তালিকা ও বিধি ধাপ ৪৬–৫০-এর (সমান্তরালে
চলছে); এখানে শুধু তার ইন্টারফেস সংজ্ঞায়িত হয়, তাদের ফাইল ছোঁয়া হয়
না। গ্রাহক ০, আয় ০, পাইলট ০। ডিজিটাল-সীমা অটল।

কাজের এলাকা শুধু নতুন স্তর
`apps/api/src/modules/domains/subdomain/` (সাবডোমেইন-মালিকানাধীন),
`domains/migrations/`-এ পরের migration, আর এই তিনটি নথি
(architecture/QA/security)। shared server wiring, OpenAPI, PROGRESS,
অন্য বিষয়ের ফাইল — কিছুই বদলানো হয় না; Coordinator wiring করবেন।

## প্রমাণিত ফাঁক (বিদ্যমান কোড পড়ে)

বিদ্যমান `domains` মডিউলে slug বিধি (৩–৪০, ছোট হাতের/সংখ্যা/একক
হাইফেন), সংরক্ষিত পরীক্ষা, দাবি/ছাড়া/বদল, ৩৬৫ দিনের পুনর্ব্যবহার
নিষেধাজ্ঞা, tombstone-এ `gone`, kill-switch, PostgreSQL snapshot
adapter ও migration 0001/0002 ইতিমধ্যে আছে। ফাঁকগুলো:

1. **অনুমতি নেই:** `DomainsService.claimSlug/renameSlug/releaseSlug`
   শুধু ইনপুট `tenantId`/`actorId` বিশ্বাস করে; অভিনেতা ওই ভাড়াটের
   মালিক/প্রশাসক কিনা যাচাইয়ের কোনো পোর্ট নেই। wiring-এ RBAC
   permission আছে, কিন্তু সার্ভিস স্তরে অন্যের ভাড়াটের নামে দাবি/
   বদল/ছাড়া আটকানোর প্রমাণ নেই।
2. **হোস্ট থেকে প্রসঙ্গ বসে না:** সার্ভার `tenantId` নেয় auth টোকেন
   থেকে; `Host` দিয়ে ভাড়াটে নির্ধারণ, সেশন-ভাড়াটে বনাম হোস্ট-
   ভাড়াটে মিল, অজানা হোস্টের আচরণ — কোনোটাই অনুরোধ-পথে নেই।
3. **সংরক্ষিত-সদৃশ নাম `system` হয়ে যায়:** `resolveHost` সংরক্ষিত
   পরীক্ষায় (lookalike/token/confusable-সহ) মিললেই `kind:"system",
   servable:true` দেয়। অর্থাৎ `official-school.<root>` বা
   `admln.<root>` ব্যবস্থার প্যানেল হিসেবে পরিবেশিত হতে পারে —
   প্রতারণার পথ। system শুধু হুবহু অনুমোদিত প্যানেল নামেই হবে।
4. **হোস্ট-শিরোনাম বিশ্বাসের সীমা লেখা নেই:** `X-Forwarded-Host`
   নীতি নেই; পোর্ট ছাঁটাই সরল (`split(":")[0]` — `a.com:80:90`,
   অ-সংখ্যা পোর্ট, সীমার বাইরের পোর্ট ধরা পড়ে না); ক্যাশ নির্দেশ
   (`Vary: Host`, tenant পৃষ্ঠা shared cache-এ না যাওয়া) ও কুকি
   পরিধির সিদ্ধান্ত এই স্তরে নেই (সেশন কুকি host-only `__Host-`,
   তা এখানে চুক্তি হিসেবে লিখতে হবে)।
5. **বদল পারমাণবিক নয়:** `renameSlug` আগে পুরোনো ছাড়ে, পরে নতুন
   দাবি করে; মাঝখানে ব্যর্থতা/প্রক্রিয়া-মৃত্যুতে ভাড়াটে ঠিকানাহীন,
   পুরোনো নাম tombstone। PostgreSQL-এও এক লেনদেন নয়।
6. **idempotency ও হার-সীমা নেই:** দ্বৈত জমা, প্রাপ্যতা-enumeration,
   বদল-চক্রে নাম পোড়ানো (প্রতিটি বদল একটি নাম ৩৬৫ দিনের জন্য
   tombstone করে) — কোনো বাজেট নেই।
7. **প্রাপ্যতা উত্তরে অতিরিক্ত তথ্য:** `checkSlug` সংরক্ষিত মিলের
   নাম (`matched`) ও পুনর্ব্যবহার নিষেধাজ্ঞার হুবহু শেষ-তারিখ
   ফেরত দেয় — দখলকারীর জন্য সময়-সংকেত।
8. **পর্দা/API সত্য এক নয়:** সেটিংস পর্দার অবস্থা (খালি/বর্তমান/
   ত্রুটি, বাংলা/ইংরেজি বার্তা) ও DNS সত্যতা (root domain/wildcard
   DNS প্রমাণিত না হলে FQDN-কে কার্যকর বলে দেখানো যাবে না) — এই
   চুক্তি নেই। `rootDomain` না থাকলে `fqdn:null` হয়, কিন্তু কেন
   কার্যকর নয় তার সৎ অবস্থা নেই।

যা ঠিক আছে এবং বদলানো হয় না: slug আকারের বিধি, সংরক্ষিত পরীক্ষার
ভেতরের নিয়ম (৪৬–৫০-এর এলাকা), tombstone/reuse-ban মেয়াদ,
kill-switch-এ ছাড়া/পড়া কখনো আটকায় না, custom domain-এর সৎ
pending অবস্থা।

## সিদ্ধান্ত

### স্তর ও পোর্ট

`subdomain/`-এর ভেতরে: `errors.js`, `messages.js` (বাংলা/ইংরেজি
একই অর্থ), `host.js` (কঠোর হোস্ট বিশ্লেষণ ও প্রসঙ্গ),
`memory-store.js`, `postgres-store.js`, `service.js`
(`SubdomainService`), `reserved-adapter.js`, `routes.js`,
`index.js`, `README.md` ও পরীক্ষা।

মূল পোর্ট `SubdomainStore` (সব async): `getSlug`,
`getActiveSlugForTenant`, `claim`, `rename`, `release` (প্রতিটি
পারমাণবিক check+write, audit একই এককে), `reserveAttempt`
(গণনা+লেখা পারমাণবিক), `getRequest`/`putRequest` (idempotency),
`countSuccessfulRenames`।

- **স্মৃতি store:** বিদ্যমান `DomainsStore`-এর একই `slugs` Map
  ভাগ করে (ops ban/custom domain-এর সঙ্গে একই সত্য; দ্বৈত সত্য
  নয়)। প্রতিটি mutation একটি synchronous critical section-এ
  যাচাই+লেখা; বদলে পুরোনো+নতুন দুই রেকর্ডের snapshot রেখে
  ব্যর্থতায় ফিরিয়ে দেওয়া হয়। বহু-instance স্মৃতি-মোডে এই
  নিশ্চয়তা নেই — সৎ সীমা, PostgreSQL-ই আসল পথ।
- **PostgreSQL store:** `packages/db` adapter-এর ওপর; দাবি/বদল/
  ছাড়া এক লেনদেনে, slug সারি `FOR UPDATE` (slug ক্রমে lock —
  deadlock এড়াতে), unique লঙ্ঘন mapped ত্রুটি। দাবি/প্রাপ্যতা/
  হোস্ট-সমাধান cross-tenant পড়া লাগে বলে এই store service-role
  সংযোগে চলবে (0002-এর মন্তব্যের সঙ্গে মিল); অনুমতি সার্ভিস স্তরে
  আগেই যাচাই হয়। RLS tenant-সংযোগে এই পথ চলবে না — Coordinator
  wiring-এ তা নিশ্চিত করবেন, নইলে ব্যর্থতা বন্ধ দিকেই (fail
  closed), ফাঁস নয়।

Coordinator-কে সব slug দাবি/বদল/ছাড়া/সমাধান এই স্তর দিয়ে চালাতে
হবে; পুরোনো `DomainsService` slug পদ্ধতি পাশাপাশি চালালে অনুমতি/
হার-সীমা এড়ানো যাবে — wiring-এর শর্ত হিসেবে লেখা থাকল।

### অনুমতি (fail closed)

`authorize({actorAccountId, tenantId, action})` পোর্ট **আবশ্যক**;
না দিলে নির্মাণই ব্যর্থ। action: `read | check | claim | rename |
release`। শুধু হুবহু `true` পাস; throw/অন্য মান = অস্বীকার।
অভিনেতা শুধু সেশন যুক্তি থেকে; ইনপুটে `tenantId`, `actorId`,
`actorAccountId`, `ownerAccountId`, `role`, `status`, `slug`-
এর বাইরে অজানা ক্ষেত্র থাকলেই `VALIDATION_ERROR`
(mass-assignment আটকানো; অজানা ক্ষেত্রের নাম error-এ প্রতিফলিত
হয় না)। অ-অনুমোদিত ও অজানা ভাড়াটে একই `SUBDOMAIN_FORBIDDEN`
পায় (অস্তিত্ব ফাঁস নয়) — পড়ার ক্ষেত্রেও।

### সংরক্ষিত নামের ইন্টারফেস (৪৬–৫০-এর সঙ্গে চুক্তি)

`reservedChecker({name, context:"subdomain"})` →
`{reserved:boolean, reason?:string}` (async হতে পারে)।
**আবশ্যক পোর্ট**; throw, অ-বস্তু, `reserved` boolean না হলে
`RESERVED_CHECK_UNAVAILABLE` — বন্ধ দিকে ব্যর্থ, নাম ছেড়ে দেওয়া
নয়। `reserved-adapter.js` বিদ্যমান `checkReserved`-কে এই আকারে
মোড়ে যাতে আজই চলতে পারে; ৪৬–৫০-এর সেবা এলে Coordinator শুধু
adapter বদলাবেন, এই স্তর বদলাবে না। উত্তরে `matched` নাম
ক্লায়েন্টের কাছে যায় না।

### নামের বিধি

বিদ্যমান একক বিধিই: trim+ছোট হাতের, ৩–৪০, `[a-z0-9]` ও একক
হাইফেন, শুরু/শেষে হাইফেন নয়, পরপর হাইফেন নয়। খালি, শুধু-সংখ্যা
(সংরক্ষিত পরীক্ষায় আটকায়), unicode/emoji, underscore, dot —
প্রত্যাখ্যান, নীরবে বদলে দেওয়া নয়। বড় হাতের রূপ একই নাম।

### হোস্ট প্রসঙ্গ

- `rootDomain` config থেকে, কঠোর যাচাই (বৈধ hostname, IP নয়,
  বিশেষ TLD নয়; `localhost` শুধু স্পষ্ট `allowLocalhostRoot`
  dev পতাকায়)। root না থাকলে হোস্ট-সমাধান
  `root_domain_not_configured` সৎ অবস্থা দেয়, অনুমান করে না।
- `Host` কঠোর বিশ্লেষণ: userinfo/space/underscore/control/
  backslash, একাধিক বা অ-সংখ্যা বা সীমার-বাইরে পোর্ট, খালি
  label, non-ASCII (punycode লাগবে) — সব `invalid_host`।
  একটি trailing dot ও বৈধ পোর্ট গ্রহণযোগ্য, বড় হাতের ভাঁজ হয়।
- `X-Forwarded-Host` **ডিফল্টে উপেক্ষিত**। শুধু
  `trustForwardedHost:true` (বিশ্বস্ত proxy-র পেছনে, Coordinator-এর
  সিদ্ধান্ত) হলে পড়া হয়, তাও একক মান ও একই কঠোর বিশ্লেষণে;
  comma-তালিকা প্রত্যাখ্যান। জাল forwarded host দিয়ে ভাড়াটে
  বদলানো যাবে না।
- শ্রেণি: `platform_root`, `system` (শুধু config-এর হুবহু
  `systemPanels` তালিকা; সংরক্ষিত-সদৃশ নাম system নয় — অজানা
  হলে `not_found`, দখল থাকলে তা হতে পারে না কারণ দাবিতেই
  আটকায়), `tenant` (হুবহু সক্রিয় slug), `gone` (ছাড়া/নিষিদ্ধ;
  tenantId ফাঁস নয়, redirect নয়), `not_found`, `invalid_host`,
  `disabled` (kill-switch), `not_configured`।
- **ক্যাশ:** tenant/gone/not_found/invalid প্রসঙ্গে
  `Cache-Control: private, no-store` ও `Vary: Host` নির্দেশ
  ফলাফলে থাকে — এক ভাড়াটের পৃষ্ঠা shared cache থেকে অন্য
  হোস্টে যাবে না। root/system-এও `Vary: Host` আবশ্যক।
- **কুকি:** সেশন কুকি host-only (`__Host-`, Domain নেই) — এক
  সাবডোমেইনের সেশন অন্য সাবডোমেইনে ব্রাউজার পাঠায় না; এই স্তর
  Domain-সহ কুকি কখনো নির্দেশ করে না। bearer/অন্য পথে সেশন
  এলে `assertSessionHost`: tenant হোস্টে সেশন-ভাড়াটে ≠
  হোস্ট-ভাড়াটে হলে `TENANT_HOST_MISMATCH` (বন্ধ দিকে ব্যর্থ);
  root/system হোস্টে ভাড়াটে-সেশন নিজে থেকে ভাড়াটে প্রসঙ্গ
  বসায় না।

### দাবি/বদল/ছাড়া, idempotency, হার-সীমা

- mutation-এ `idempotencyKey` আবশ্যক (১৬–১২৮, `[A-Za-z0-9_-]`)।
  একই অভিনেতা+ভাড়াটে+key+একই ছাপ (কাজ+নাম-এর SHA-256) হলে
  আগের ফল replay; ভিন্ন ছাপে `IDEMPOTENCY_CONFLICT`। replay-এর
  আগেও অনুমতি যাচাই হয় — সাবেক সদস্য জীবন্ত তথ্য পায় না।
  একই প্রক্রিয়ায় চলমান যমজ অনুরোধ একই promise-এ যোগ দেয়।
  ব্যর্থ mutation-এর রেকর্ড থাকে না; পুনঃচেষ্টা নতুন করে চলে
  কিন্তু হার-বাজেট খরচ হয়।
- হার-সীমা server config থেকে: প্রাপ্যতা-পরীক্ষা বাজেট
  (অভিনেতা+ভাড়াটে), mutation বাজেট, আর সফল বদলের জানালা-ক্যাপ
  (নাম পোড়ানো ঠেকাতে)। বাজেট কাজের **আগে** পারমাণবিকভাবে
  সংরক্ষিত হয় (স্মৃতিতে synchronous গণনা+লেখা, PostgreSQL-এ
  per-key advisory lock-সহ লেনদেন) — concurrent burst এড়াতে
  পারে না। replay বাজেট খরচ করে না। যাচাই-ব্যর্থ (আকার) অনুরোধ
  বাজেট খরচ করে না; অনুমতি-ব্যর্থও নয় (অন্যের বাজেট পোড়ানো
  ঠেকাতে) — host IP বালতি আলাদা প্রতিরক্ষা, wiring-এর।
- বদল: নতুন নাম পূর্ণ যাচাইয়ের পর একক এককে পুরোনো tombstone
  (৩৬৫ দিন reuse-ban, `gone`) + নতুন সক্রিয়। মাঝপথে ব্যর্থতায়
  পুরোনো ঠিকানা অক্ষত। নিজের ছাড়া নাম ban-এর ভেতরে ফেরত নেওয়া
  যায় (ধারাবাহিকতা); অন্যের ছাড়া নাম ban শেষ না হলে নয়।
- ছাড়া kill-switch-এ আটকায় না; দাবি/বদল `slugClaim` পতাকায়
  আটকায়; সমাধান `resolution` পতাকায় `disabled` সৎ অবস্থা দেয়।

### প্রাপ্যতা ও সেটিংস পর্দার চুক্তি (ধাপ ৪৩)

`checkAvailability` অবস্থা: `available | yours | taken |
reserved | reuse_banned | invalid` — মালিক, `matched`,
ban-শেষের তারিখ কোনোটাই ফাঁস নয়। প্রতিটি অবস্থা/ত্রুটির বাংলা ও
ইংরেজি বার্তা একই অর্থে `messages.js` থেকে; পর্দা ও API একই
সত্য বলে। `settingsView({locale})`: বর্তমান ঠিকানা বা সৎ খালি
অবস্থা, কাজের অনুমতি (kill-switch-সহ), মোবাইল-উপযোগী ক্ষেত্র
বিবরণ, আর DNS সত্যতা — `dnsState: root_domain_not_configured |
wildcard_dns_unproven | wildcard_dns_proven`। শেষটি শুধু
Coordinator/ops আসল DNS+TLS প্রমাণের পর config-এ বসালে; কোড
নিজে কখনো প্রমাণিত বলে না। FQDN দেখানো আর কার্যকর দাবি করা
আলাদা: প্রমাণ না থাকলে `servableViaDns:false`।

### Migration 0003 (সংরক্ষিত নম্বর)

`domains/migrations/`-এ বিদ্যমান সর্বোচ্চ 0002; এই বিষয়ের জন্য
**0003** সংরক্ষিত: `domains_subdomain_requests` (idempotency:
actor+tenant+key UNIQUE, ছাপ, কাজ, ফলাফল JSON, অবস্থা),
`domains_subdomain_attempts` (হার-সীমার প্রচেষ্টা),
সূচক, RLS enable+force (tenant নীতি; প্রাক-প্রসঙ্গ service
ভূমিকার জন্য app ভূমিকায় মেলে না — বন্ধ দিকে ব্যর্থ)।
`domains_slugs`-এ নতুন কলাম নয়; আগের migration ছোঁয়া হয় না।
সমান্তরাল বিষয় একই নম্বর নিলে Coordinator পুনঃসংখ্যা করবেন —
নম্বরটি এখানে ঘোষিত, সংঘর্ষ লুকানো নয়। down ঠিক উল্টো ক্রমে ফেলে।

## আটকানো (সৎ)

- আসল ডোমেইন/wildcard DNS/TLS এই পরিবেশে নেই — হোস্ট-সমাধান
  কোডে প্রমাণিত, জীবন্ত DNS নয়; `wildcard_dns_unproven`-ই সৎ
  অবস্থা যতক্ষণ মালিক ডোমেইন+DNS প্রমাণ না করেন।
- আসল PostgreSQL-এ migration/লেনদেন প্রয়োগ হয়নি — fake pool
  দিয়ে SQL আকার ও লেনদেন-সীমানা প্রমাণিত।
- host wiring (route বদল, `authorize` বাঁধাই, `trustForwardedHost`
  সিদ্ধান্ত, cache header প্রয়োগ, পুরোনো slug পদ্ধতি বন্ধ করা)
  Coordinator-এর; wiring না হলে এই স্তর জীবন্ত পথে নেই — পাস
  বলে চালানো হবে না।
- সংরক্ষিত নামের চূড়ান্ত বিধি ৪৬–৫০-এর; এখানে adapter দিয়ে
  বিদ্যমান বিধি চলে, তাদের সেবা এলে বদলি শুধু wiring-এ।

## QA/Security ফেরত-চক্রের সিদ্ধান্ত

প্রথম চক্রে পাঁচটি প্রান্তিক ত্রুটি পাওয়া গেছে; সিদ্ধান্ত ও
সংশোধন: (১) replay উত্তরের আকার মূল উত্তরের সমান
(`replayRecorded:true`, `auditHookDelivered:null`); (২) ৬৪
অক্ষরের বেশি অবৈধ slug উত্তরে প্রতিফলিত হয় না; (৩) suggestions
`base` সর্বোচ্চ ২০০ অক্ষর; (৪) actor/tenant id trim হয় না —
হুবহু আকার আবশ্যক, স্বতন্ত্র id মেশে না; (৫) per-tenant mutex
map settle-এ পরিষ্কার হয় এবং attempts একই-kind মেয়াদোত্তীর্ণ
সারি ছাঁটাই করে। সংশোধনের পর পূর্ণ পুনঃপরীক্ষা: মডিউল পরীক্ষা
২৮/২৮, বিদ্যমান domains-সহ ৫৫/৫৫, QA probe ৫১/৫১, Security
আক্রমণ ৬৮/৬৮ আটকানো, syntax ৭৮৫/৭৮৫। বিস্তারিত QA ও Security
প্রতিবেদনে।

অবশিষ্ট স্বীকৃত সীমা: পুরোনো slug handler পাশাপাশি চললে এই
স্তরের সুরক্ষা এড়ানো যায় (wiring শর্ত), cache header প্রয়োগ ও
www redirect সার্ভারের, PostgreSQL আসল সার্ভারে অপ্রমাণিত,
বহু-instance স্মৃতি-মোডে বাজেট instance-প্রতি, attempts/requests
retention host cleanup-এর, জীবন্ত DNS/TLS অপ্রমাণিত।
