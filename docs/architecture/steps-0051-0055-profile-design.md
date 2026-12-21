# ধাপ ৫১–৫৫ — প্রোফাইল: Architect নকশা

## পরিধি ও সীমানা

প্রদর্শন-নাম, পরিচিতি (bio), ভাষা-পছন্দ ও ক্ষেত্রভিত্তিক দৃশ্যমানতা
দেখা/বদলানো, প্রকাশ্য রূপের পূর্বদর্শন, অন্যের প্রোফাইলে সম্পাদনা
নিষেধ — এই বিষয়ের কাজ। ছবি আপলোড (ধাপ ৫৬–৬০) আলাদা বিষয়:
প্রোফাইল ছবি বানায় না, আপলোড নেয় না, শুধু `ProfileAvatarPort`
ইন্টারফেস দিয়ে ছবি-বিষয়ের ফলাফল (URL বা ছবি-নেই) দেখায়; ছবি না
থাকলে আদ্যক্ষর। সুনাম খাতার হিসাবও এখানে বানানো হয় না। বিদ্যমান
`IdentityService.getPublicProfile/getPrivateProfile/updateProfile`
পুনরাবৃত্তি করা হয় না: নতুন `identity/profile/` স্তর তার ফাঁক বন্ধ
করে, Coordinator wiring-এ পুরোনো প্রোফাইল route তিনটির বদলে এই
স্তরের route বসাবেন (দ্বৈত mount নয়)। গ্রাহক ০, আয় ০, পাইলট ০।
ডিজিটাল-সীমা অটল; সামাজিক ফিড এই বিষয়ে নেই।

## প্রমাণিত ফাঁক (বিদ্যমান কোড পড়ে)

1. **দৃশ্যমানতার পছন্দ নেই:** bio, locale, avatar, verificationLevel
   সবসময় প্রকাশ্য। ভাষা-পছন্দ ব্যক্তিগত পছন্দ হলেও প্রকাশ্য উত্তরে
   যায়; bio লুকানোর কোনো পথ নেই। «কোন ক্ষেত্র কে দেখবে» বিধিই নেই।
2. **অজানা ক্ষেত্র নীরবে উপেক্ষিত:** `updateProfile` শুধু নিষিদ্ধ
   তালিকার ক্ষেত্র আটকায়; `isAdmin`, `tenantId`, `reputation` জাতীয়
   অজানা ক্ষেত্র নীরবে ফেলে দিয়ে সফল উত্তর দেয় (ভুয়া সাফল্যের
   কাছাকাছি)। patch `null`/অ-বস্তু হলে `Object.keys` crash করে।
   খালি patch-ও `updatedAt` বদলে সফল বলে।
3. **সমান্তরাল সম্পাদনায় নীরব হারানো:** সংস্করণ (version) নেই;
   পড়া→বদল→পুরো upsert বলে দুই যন্ত্রে একসঙ্গে সম্পাদনায় একজনের
   বদল অন্যজনের পুরোনো কপি দিয়ে নীরবে মুছে যায়।
4. **নাম বদলের সীমা/ইতিহাস নেই:** প্রদর্শন-নাম সীমাহীন বদলানো যায়
   (প্রতারণা/ঘন ঘন পরিচয় বদলের পথ); কোনো audit রেকর্ডও থাকে না।
5. **বন্ধ হিসাবের প্রোফাইল বদলানো যায়:** `updateProfile`/
   `getPrivateProfile` শুধু অস্তিত্ব দেখে, অবস্থা নয় — বন্ধ
   (closed) হিসাবের নামেও সম্পাদনা চলে সার্ভিস স্তরে। প্রকাশ্য
   পথে pending/closed/অজানা একই `ACCOUNT_NOT_FOUND` — এটি ঠিক আছে,
   বদলানো হয় না।
6. **যাচাই দুর্বল ও অসঙ্গত:** displayName সার্ভিসে ৮০, DB-তে ১২০;
   bio সার্ভিসে ৫০০ (UTF-16 এককে), DB-তে ২০০০। BiDi override,
   zero-width, নিয়ন্ত্রণ-অক্ষর (bio-তে সবই) আটকায় না; শুধু
   emoji/যতিচিহ্নের নাম চলে। বাংলা যুক্তাক্ষর UTF-16 গণনায় ভুল
   মাপে।
7. **ছবি সরাসরি URL দিয়ে বসানো যায়:** প্রোফাইল patch-এই
   `avatarUrl` বদলানো যায় — ছবি-বিষয়ের (৫৬–৬০) যাচাই/প্রক্রিয়াকরণ
   পথ পাশ কাটিয়ে বাইরের URL বসে (tracking ঝুঁকি README-তে স্বীকৃত)।
8. **প্রশাসকের দেখার পথ ও তার audit নেই:** «শুধু নিজের ও
   প্রশাসকের» ক্ষেত্রের জন্য প্রশাসক-দৃশ্য নেই; থাকলেও কে দেখল
   তার রেকর্ড থাকত না।
9. **পর্দায় সম্পাদনা/পূর্বদর্শন/আদ্যক্ষর নেই:** web dashboard-এর
   প্রোফাইল প্যানেল শুধু পড়ার; সম্পাদনা ফর্ম, প্রকাশ্য পূর্বদর্শন,
   ছবি না থাকলে আদ্যক্ষর — কোনোটিই নেই। প্রকাশ্য উত্তরে স্থায়ী
   `accountId`-ও যায় (handle-ই প্রকাশ্য পরিচয়, id অপ্রয়োজনীয়)।

যা ঠিক আছে এবং বদলানো হয় না: pending/closed/অজানা প্রকাশ্য
উত্তরে অভিন্ন not-found, handle-ই প্রকাশ্য চাবি, avatar URL-এর
কঠোর যাচাই (`validation.ts`), kill-switch-এ mutation বন্ধ,
route-এ হার-সীমা ঘোষণা।

## সিদ্ধান্ত

### স্তর ও পোর্ট

`identity/profile/`-এর ভেতরে: `errors.ts`, `types.ts`,
`validation.ts`, `service.ts` (`ProfileService`), `memory-store.ts`,
`postgres-store.ts`, `routes.ts`, `screen.ts`, `index.ts`,
`README.md` ও পরীক্ষা। মূল পোর্ট `ProfileStore`:
`findByAccountId`, `findByHandle`, `reserveAttempt` (কাজের আগে
পারমাণবিক হার-সংরক্ষণ), `commitUpdate` (একটি পারমাণবিক একক:
সংস্করণ-পরীক্ষা + নাম-বদলের সীমা + প্রোফাইল লেখা + নাম-ইতিহাস +
audit outbox), `appendAudit` (প্রশাসক-দেখার রেকর্ড),
`listAuditRecords`।

- **PostgreSQL store:** migration 0009-এর ওপর এক লেনদেনে
  per-account advisory lock → হিসাবের সারি lock ও অবস্থা পুনঃপরীক্ষা
  → প্রোফাইল সারি lock ও সংস্করণ মিল → নাম-সীমা গণনা → upsert
  (পুরোনো `avatar_url` স্তম্ভ ছোঁয়া হয় না) → ইতিহাস ও audit insert।
  অর্ধেক বদল অসম্ভব।
- **স্মৃতি store:** প্রক্রিয়া-ভেতরে একটি mutex দিয়ে একই ক্রম;
  seed দিয়ে হিসাব/প্রোফাইল বসাতে হয় (পরীক্ষা/dev)। বহু-instance
  স্মৃতি-মোডে নিশ্চয়তা নেই — সৎ সীমা, PostgreSQL-ই আসল পথ।
  খালি স্মৃতি store production-এ বসালে প্রোফাইল not-found বলবে,
  ভুয়া তথ্য নয়।

### ক্ষেত্র ও দৃশ্যমানতা

| ক্ষেত্র | প্রকাশ্য | সদস্য (একই ভাড়াটে) | শুধু নিজে | প্রশাসক |
|---|---|---|---|---|
| handle, displayName, verificationLevel | হ্যাঁ | হ্যাঁ | হ্যাঁ | হ্যাঁ |
| ছবি (avatar) | `avatarVisibility` অনুযায়ী | ঐ | হ্যাঁ | হ্যাঁ |
| bio | `bioVisibility` অনুযায়ী | ঐ | হ্যাঁ | হ্যাঁ |
| locale | `localeVisibility` অনুযায়ী | ঐ | হ্যাঁ | হ্যাঁ |
| email, phone, জন্মতারিখ, অবস্থা, সংস্করণ, দৃশ্যমানতা-সেটিংস | কখনো নয় | কখনো নয় | অবস্থা/সংস্করণ/সেটিংস হ্যাঁ; email/phone/জন্মতারিখ এই স্তরে নেই (পরিচয় স্তরের) | অবস্থা/সংস্করণ/সেটিংস হ্যাঁ, email/phone/জন্মতারিখ নয় |

দৃশ্যমানতার মান: `public` | `members` | `private`। Default:
bio `public` (বিদ্যমান আচরণ), avatar `public`, locale `private`
(নতুন, নিরাপদ — ভাষা ব্যক্তিগত পছন্দ; wiring-এ এই বদল জানাতে
হবে)। লুকানো ক্ষেত্র উত্তরে **থাকেই না** (bio/locale-এর key
অনুপস্থিত); ছবি লুকানো থাকলে `avatarUrl: null` + আদ্যক্ষর —
ছবি আছে কিনা তাও ফাঁস হয় না। দৃশ্যমানতা-সেটিংস নিজে কখনো
অন্যের উত্তরে যায় না। প্রকাশ্য উত্তরে `accountId` নেই।

**সদস্য (members)** মানে: দর্শক লগইন-করা, অনুরোধে ভাড়াটে প্রসঙ্গ
(`tenantId`, host session থেকে) আছে, এবং host-এর
`sharesTenant(viewerId, subjectId, tenantId)` পোর্ট হুবহু `true`
বলেছে। পোর্ট না থাকলে, প্রসঙ্গ না থাকলে, বা পোর্ট throw করলে
members-ক্ষেত্র লুকানো থাকে (fail closed) — ভাড়াটে প্রসঙ্গের
বাইরে তথ্য দেখা যায় না। দর্শকের পরিচয়/প্রশাসকত্ব/ভাড়াটে কখনো
body/query থেকে আসে না; `isPlatformAdmin` শুধু হুবহু `true`
(host RBAC `platform.user.read` থেকে) হলে গণ্য।

### হিসাবের অবস্থা

- **active:** সব পথ স্বাভাবিক।
- **pending_verification:** নিজে পড়া/সম্পাদনা/পূর্বদর্শন পারে
  (প্রস্তুতি), কিন্তু প্রকাশ্য/সদস্য দৃশ্য নেই — not-found;
  পূর্বদর্শনে `published: false` সৎভাবে থাকে। প্রশাসক দেখতে পান।
- **closed (মুছে/বন্ধ):** নিজে পড়া/সম্পাদনা `ACCOUNT_CLOSED`;
  প্রকাশ্য/সদস্যের কাছে অজানা handle-এর মতোই
  `PROFILE_NOT_FOUND` (অস্তিত্ব/অবস্থা ফাঁস নয়)। প্রশাসক শুধু
  tombstone দেখেন: handle, অবস্থা, verificationLevel — নাম, bio,
  locale, ছবি, সেটিংস নয়।
- **অজানা handle:** সব অ-প্রশাসক পথে একই `PROFILE_NOT_FOUND`।

### সম্পাদনা (PATCH)

অভিনেতা শুধু সেশন থেকে। Allowlist ক্ষেত্র:
`displayName`, `bio`, `locale`, `bioVisibility`,
`localeVisibility`, `avatarVisibility`, `expectedVersion`
(আবশ্যক)। এর বাইরে যেকোনো ক্ষেত্র — `avatarUrl`, `email`,
`handle`, `role`, `accountId`, অজানা যেকোনো — 
`PROFILE_FIELD_FORBIDDEN`; অজানা ক্ষেত্রের নাম উত্তরে প্রতিফলিত
হয় না (`details.field: "unknown"`)। খালি patch বা শুধু
`expectedVersion` হলে `VALIDATION_ERROR`।

- **Optimistic concurrency:** `expectedVersion` বর্তমান সংস্করণের
  সঙ্গে না মিললে `PROFILE_VERSION_CONFLICT` (409), উত্তরে শুধু
  নিজের বর্তমান সংস্করণ — দুই যন্ত্রের দ্বিতীয়জন পুরোনো কপি দিয়ে
  প্রথমজনের বদল মুছতে পারে না; আবার পড়ে জমা দিতে হয়। প্রোফাইল
  সারি না থাকলে সংস্করণ ০, প্রথম বদলে ১।
- **No-op:** সব মান হুবহু আগের মতো হলে সংস্করণ বাড়ে না, audit
  লেখা হয় না, নাম-বদল গণনা হয় না; উত্তর সৎভাবে
  `changedFields: []`।
- **নাম বদলের সীমা:** জানালায় (default ৩০ দিন) সর্বোচ্চ ৫ বার
  প্রকৃত নাম-বদল; সীমা পার হলে `PROFILE_NAME_CHANGE_LIMITED`
  (429) ও `nextAllowedAt`। গণনা ও লেখা একই commit-এ, তাই
  concurrent চেষ্টায় সীমা এড়ানো যায় না। প্রথম প্রোফাইল তৈরির
  নাম গণনায় পড়ে না।
- **হার-সীমা:** সম্পাদনা-প্রচেষ্টা কাজের আগেই পারমাণবিকভাবে
  সংরক্ষিত হয় (default ঘণ্টায় ৩০/হিসাব, ব্যর্থসহ; concurrent
  burst-এও)। যাচাই-ব্যর্থ অনুরোধ এই বাজেট খরচ করে না — host-এর
  IP/account বালতি (route ঘোষণা) তখন প্রতিরক্ষা, wiring-এ প্রমাণ
  বাকি (আগের বিষয়গুলোর মতোই লিপিবদ্ধ সীমা)।
- **Audit:** প্রতিটি প্রকৃত বদলে outbox রেকর্ড একই commit-এ;
  রেকর্ডে শুধু বদলানো ক্ষেত্রের **নাম**, মান নয় (bio/নামের
  গোপনীয়তা)। ঐচ্ছিক hook commit-এর পরে; ব্যর্থ হলে বদল বাতিল
  হয় না, ফলাফলে `auditHookDelivered: false` সৎভাবে থাকে।
- Kill-switch (`module`) চললে সম্পাদনা বন্ধ, পড়া চলে।

### যাচাই

- **displayName:** NFC, trim, ভেতরের ফাঁকা একক space; ১–৮০
  code point; অন্তত একটি অক্ষর/সংখ্যা (শুধু emoji/যতিচিহ্ন নয়);
  নিয়ন্ত্রণ-অক্ষর, BiDi override/isolate, zero-width শ্রেণি
  (ZWSP/LRM/RLM/word-joiner/soft-hyphen/FEFF; ZWJ/ZWNJ বৈধ বাংলা
  বলে চলে), `://` ও `@` নিষেধ। বাংলা যুক্তাক্ষর অক্ষত।
- **bio:** NFC, CRLF→LF, trim, পরপর ৩+ ফাঁকা লাইন ২-এ; ০–৫০০
  code point; newline ছাড়া নিয়ন্ত্রণ/BiDi/zero-width শ্রেণি
  নিষেধ। লেখা সবসময় plain text — পর্দায় escape হয়ে দেখায়,
  link হিসেবে নয় (ক্ষতিকর লেখা অন্যের পর্দা ভাঙতে/প্রতারণা
  করতে পারে না এই স্তরে)।
- **locale:** শুধু `bn`/`en`, নীরব fallback নয়।
- **handle (পড়ার পথে):** trim+lowercase, মূল বিধি
  `^[a-z][a-z0-9_]{2,29}$`; না মিললে not-found (validation
  আকারে অস্তিত্বের ইঙ্গিত নয়)।
- **ছবি পোর্টের ফল:** URL থাকলে বিদ্যমান কঠোর
  `validateAvatarUrl` দিয়ে যাচাই; অবৈধ/throw হলে
  `avatarState: "unavailable"`, URL উত্তরে যায় না, আদ্যক্ষর
  দেখায় — ভাঙা/ক্ষতিকর URL পর্দায় পৌঁছায় না। পোর্ট না থাকলে
  পুরোনো সারির `avatar_url` (আগেই যাচাই করা) fallback; পোর্ট
  হুবহু `null` বললে ছবি-নেই (fallback নয়)।

### প্রশাসক-দৃশ্য

`GET /api/v1/identity/admin/profiles/:handle`, অনুমতি
`platform.user.read` (route ঘোষণা + handler পুনঃপরীক্ষা +
service-এ admin যাচাই সবার আগে, যাতে অ-প্রশাসকের কাছে handle
আছে কিনা তাও ফাঁস না হয়)। প্রশাসক সম্পাদনা করতে পারেন না এই
পথে (`canEdit: false`)। প্রতিটি প্রশাসক-দেখা আগে audit outbox-এ
লেখা হয়; লেখা ব্যর্থ হলে উত্তরই দেওয়া হয় না (fail closed)।
বন্ধ হিসাবের tombstone উপরে বর্ণিত।

### পর্দা ও API মিলন (screen.ts)

Framework-agnostic render: `renderProfileCard` (প্রকাশ্য/সদস্য/
নিজের কার্ড; সম্পাদনা বোতাম শুধু `canEdit` হলে — অন্যের
প্রোফাইলে কখনো নয়), `renderProfileEditForm` (শুধু নিজের
দৃশ্য থেকে; নাম/bio/locale/তিন দৃশ্যমানতা, `expectedVersion`
hidden, প্রকাশ্য পূর্বদর্শন একই কার্ড-render দিয়ে, তাই পর্দা ও
API একই সত্য বলে)। বাংলা ও ইংরেজি লেখার key-সমতা পরীক্ষিত;
সব ব্যবহারকারী-লেখা escape; ছবি না থাকলে আদ্যক্ষর (নামের প্রথম
দুই শব্দের প্রথম grapheme, বাংলা যুক্তাক্ষর ভাঙে না); মোবাইলে
label-সহ বড় ছোঁয়ার জায়গা, `maxlength` সার্ভারের সীমার সঙ্গে
মিলিয়ে। এই render এখনো web app-এ mount হয়নি — Coordinator
wiring (main/i18n/styles shared ফাইল এই দলের নয়)।

### Migration 0009 (সংরক্ষিত নম্বর, Coordinator যাচাই করবেন)

`identity_profiles`-এ `bio_visibility`, `locale_visibility`,
`avatar_visibility` (enum CHECK, default উপরের মতো), `version`
(≥১), bio/displayName দৈর্ঘ্য CHECK সার্ভিসের সীমার সঙ্গে মিলিয়ে
কড়া করা হয় না পুরোনো সারি ভাঙার ভয়ে — শুধু নতুন স্তম্ভ ও
টেবিল: `identity_profile_name_changes`,
`identity_profile_update_attempts`,
`identity_profile_audit_outbox` (সব FK, RLS enable+force, app
ভূমিকায় নীতি নেই — service ভূমিকা ছাড়া fail closed; GRANT
host wiring-এর চুক্তি)। down ঠিক উল্টো। আগের migration ছোঁয়া
হয় না। পুরোনো সারির `version` default ১।

## আটকানো (সৎ)

আসল PostgreSQL-এ migration প্রয়োগ ও লেনদেনের প্রমাণ এই
পরিবেশে নেই — fake pool দিয়ে SQL আকার ও লেনদেন-সীমানা
প্রমাণিত, জীবন্ত সার্ভার নয়। Host wiring (পুরোনো route বদলি,
`sharesTenant` ও ছবি পোর্ট বসানো, `platform.user.read` RBAC,
tenant প্রসঙ্গ session থেকে, web পর্দা mount, হার-বালতি
কার্যকর করা) Coordinator-এর; wiring না হলে এই স্তর জীবন্ত পথে
নেই — পাস বলে চালানো হবে না। ছবি আপলোডের আসল ফল (৫৬–৬০) ও
সুনাম দেখানো এই স্তরে নেই। নামে «Official»/সরকারি দাবি ও
homoglyph প্রতারণা সংরক্ষিত-নাম/পর্যালোচনা বিষয়ের অবশিষ্ট
ঝুঁকি। email/phone/জন্মতারিখ বদলের পথ পরিচয় স্তরের, এখানে নয়।

## QA ফেরত-চক্রের সিদ্ধান্ত

QA দুটি ত্রুটি পেয়ে ফেরত পাঠিয়েছিল; সিদ্ধান্ত ও সংশোধন:

1. store-এর কাঁচা ত্রুটি (reserve/read পথে) caller-এর কাছে
   অপরিবর্তিতভাবে যেত। সিদ্ধান্ত: সব store ডাক `guardStore`
   দিয়ে মোড়া; কাঁচা ত্রুটি detail-ছাড়া `PROFILE_FAILED`।
2. bio-তে tab প্রত্যাখ্যাত হতো। সিদ্ধান্ত: tab space হয়ে
   সংরক্ষিত হয়; অন্য নিয়ন্ত্রণ-অক্ষর আগের মতোই নিষেধ।

পর্যবেক্ষণে সিদ্ধান্ত: no-op সম্পাদনাও attempt বাজেট খরচ করে
(probe/spam ঠেকাতে; সংস্করণ/audit/নাম-গণনা বদলায় না);
«Official» দাবির নাম গৃহীত হয় — সংরক্ষিত-নাম/পর্যালোচনা
বিষয়ের অবশিষ্ট ঝুঁকি, এখানে লুকানো নয়।

## Security ফেরত-চক্রের সিদ্ধান্ত

Security-র আক্রমণ-চেষ্টায় খোলা পথ পাওয়া যায়নি (১৬ আটকানো,
০ খোলা)। লিপিবদ্ধ অবশিষ্ট ঝুঁকি দুটি: যাচাই-ব্যর্থ অনুরোধ
in-module বাজেট খরচ করে না (host IP/account বালতি প্রতিরক্ষা,
wiring-এ প্রমাণ বাকি) এবং «Official»/homoglyph নামের প্রতারণা
(সংরক্ষিত তালিকা ও পর্যালোচনা আলাদা বিষয়ের)। audit outbox
হিসাব hard-delete হলে FK cascade-এ মুছে যায় — retention host
cleanup-এর কাজ, স্বয়ংক্রিয় নয়।
