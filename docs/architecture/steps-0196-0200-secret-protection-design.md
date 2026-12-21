# ধাপ ১৯৬–২০০ — গোপন তথ্য সুরক্ষা: Architect নকশা

## পরিধি ও সীমানা
পেমেন্ট, মেইল ও বাইরের সেবার চাবি কোড, লগ ও পর্দার বাইরে গোপন
ভান্ডারে (vault) রাখা, পরিবেশ অনুযায়ী আলাদা চাবি, ফাঁসের সন্দেহে
ঘূর্ণন (rotation), ব্যবহারের রেকর্ড (মান নয়) ও ফাঁস খোঁজার পরীক্ষা।
বাদ: কোডে/নথিতে আসল মান, পর্দায় মান দেখানো, একই চাবি সব পরিবেশে,
অনুরোধের body-তে মান গ্রহণ। কাজ শুধু
`apps/api/src/modules/platform/secrets/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS-এ হাত নয়;
wired না হওয়া পর্যন্ত live দাবি নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`secret_references`, `secret_access_log`, `admin/secrets`,
`platform/secrets` — apps/packages/docs-architecture-এ **০টি** মিল।
`tools/secret_scan.py` (push/CI gate) ও identity-র নিজের secret
handling আছে, কিন্তু ভান্ডার থেকে পড়া, পরিবেশ-আলাদা বাঁধন, ঘূর্ণন,
ব্যবহারের রেকর্ড বা অবস্থা-পর্দা — কিছুই ছিল না। নির্ভরতা
(পেমেন্ট অ্যাডাপ্টার, ওয়েবহুক, মেইল সৎ অবস্থা, অডিট, পর্যবেক্ষণ)
port দিয়ে যুক্ত হয়; আসল vault/provider এই পরিবেশে নেই — সেই অংশ
সৎভাবে `*_NOT_CONFIGURED` 503, ভুয়া সাফল্য নয়।

## অপরিবর্তনীয় নিয়ম (spec ১৯৬–২০০)
1. **মান কখনো লগ, ত্রুটি বার্তা, পর্দা বা প্রতিবেদনে আসে না।**
   ত্রুটি-বার্তা স্থির (static); port-এর কাঁচা ত্রুটি ফেলে দেওয়া হয়;
   status পর্দা/API মান পড়েই না (`describe` শুধু); scan ফলাফলে
   শুধু label+path, মিলে-যাওয়া লেখা নয়; access log-এ মানের
   কোনো ক্ষেত্রই নেই (DB-তেও নয়)।
2. **ঘূর্ণনে পুরোনো মান অকার্যকর হয় ও তা যাচাই করা হয়।**
   নতুন মান আগে ভান্ডারের পথে বসে (পর্দা/body দিয়ে নয়), সেবা
   যাচাই (verify) পাস, সব consumer মডিউল নতুন সংস্করণ স্বীকার
   (ack + self-check) করলে তবেই পুরোনো revoke, তারপর
   `isValid(পুরোনো)=false` ও `isValid(নতুন)=true` যাচাই — তবেই
   `completed`। যাচাই ব্যর্থ হলে `rotation_unverified`, সফল নয়।
3. **চাবি না থাকলে সংশ্লিষ্ট সুবিধা সৎভাবে আটকে থাকে।**
   অনুপস্থিত/অনিবন্ধিত/ভান্ডার-অনুপলব্ধ — প্রতিটিতে নির্দিষ্ট 503
   ও `bootCheck`-এ আটকানো মডিউলের তালিকা; খালি/ভুয়া মান ফেরত নয়।

## সিদ্ধান্ত
- **সংজ্ঞা সার্ভার-ঘোষিত:** কোন চাবি (নাম), কোন সেবা, কোন কোন
  পরিবেশ, কোন মডিউল consumer — host config-এ; পর্দা থেকে সংজ্ঞা
  বানানো যায় না। নাম `^[A-Z][A-Z0-9_]{2,80}$`, পরিবেশ
  production/staging/development/test।
- **ভান্ডার-রেফারেন্স পরিবেশে বাঁধা:** `vault://<env>/<service>/<NAME>`
  হুবহু মিলতে হবে — এক পরিবেশের রেফারেন্স অন্য পরিবেশে বসানো
  গঠনগতভাবেই অসম্ভব (`VAULT_REF_ENVIRONMENT_MISMATCH`)। তবু মান
  হুবহু এক হলে (ভুল করে একই মান দুই ভান্ডারে) resolve-এর সময়
  in-memory তুলনায় ধরা পড়ে `ENVIRONMENT_KEY_REUSE` — মান ফেরত
  যায় না, তুলনার ফল ছাড়া কিছু লেখা হয় না।
- **মান শুধু সার্ভারের ভেতরে:** `resolveForServer` শুধু ঘোষিত
  consumer মডিউলের জন্য (host-এর in-process ডাক); কোনো API পথ
  মান দেয় না। Admin/developer ভূমিকা দিয়ে মান পড়ার পথই নেই।
  প্রতিটি resolve (সফল/ব্যর্থ) access log-এ: নাম, পরিবেশ, মডিউল,
  উদ্দেশ্য, ফল, সংস্করণ — মান নয়।
- **ঘূর্ণন দুই রকম:** সাধারণ — verify → সব consumer ack → revoke
  পুরোনো → যাচাই। জরুরি (ফাঁসের সন্দেহ, `emergency:true`) — verify
  → আগে পুরোনো revoke+যাচাই → consumer ack; মাঝে পুরোনো ধরে
  থাকা মডিউল সৎভাবে ব্যর্থ হবে, অবস্থা `degraded`। অর্ধেক
  মডিউলে নতুন/অর্ধেকে পুরোনো হলে `rotation_incomplete` + alert,
  পুরোনো (সাধারণ পথে) তখনো revoke হয়নি, আবার rotate ডাকলে
  শুধু বাকি মডিউলগুলোতে propagation resume হয়। Consumer-এর
  self-check ব্যর্থ (যেমন ঘূর্ণনের পর ওয়েবহুক স্বাক্ষর না মেলা)
  ack হিসেবে গণনা হয় না।
- **মাঝপথে পুরোনো মানের অনুরোধ:** `checkPresentedVersion` —
  চলমান সাধারণ ঘূর্ণনে পুরোনো সংস্করণ grace-এ গ্রহণযোগ্য,
  সম্পন্ন/জরুরি ঘূর্ণনের পর পুরোনো সংস্করণ প্রত্যাখ্যান
  (`OLD_VERSION_REJECTED`)। ওয়েবহুক যাচাই এই সিদ্ধান্ত ব্যবহার করে।
- **অডিট আগে:** rotate শুরুর আগে audit লেখা; না গেলে ঘূর্ণন
  শুরুই নয় (`AUDIT_UNAVAILABLE`), audit port না থাকলে 503।
  একই চাবিতে একসঙ্গে একটি ঘূর্ণন, idempotency key-তে একই ফল,
  ভিন্ন payload-এ সংঘর্ষ। Rotate হার-সীমা ঘণ্টায় ১০/actor।
- **ফাঁস খোঁজা:** `scanForLeaks` নথি/কোডের লেখায় pattern
  (private key, bearer, api-key/password assignment, JWT,
  password-সহ connection string) ও বর্তমান আসল মানের হুবহু
  উপস্থিতি খোঁজে; ফলাফলে শুধু `{path,label}` গণনাসহ।
  Placeholder (example/changeme/`${...}`/env-রেফারেন্স) ফাঁস নয়।
  `redact()` লগে যাওয়ার আগে একই pattern+আসল মান মুছে দেয়।
  ভান্ডার অনুপলব্ধ হলে scan `incomplete` চিহ্নিত — পরিষ্কার বলে
  দাবি নয়।
- **ভূমিকা:** status `platform_admin` + `security_auditor`
  (পড়া-মাত্র); rotate শুধু `platform_admin`; reference নিবন্ধন
  শুধু admin; scan admin/architect/security_auditor। Actor host
  session থেকে; body/query-র ভূমিকা/ভাড়াটে উপেক্ষা। প্ল্যাটফর্ম-
  স্তরের কাজ, ভাড়াটের তথ্য নেই। Body/query-তে মান-বহনকারী
  ক্ষেত্র (value/secret/token/password/apiKey/key) থাকলেই
  `SECRET_VALUE_IN_REQUEST` — মান গ্রহণই হয় না, লগেও নয়।

## API ও পর্দা (ধাপ ১৯৮)
`GET /api/admin/secrets/status`,
`POST /api/admin/secrets/rotate` (spec-এর দুটিই) — pure handler;
shared wiring/OpenAPI Coordinator-এর। পর্দা: অ্যাডমিন গোপন-তথ্য
অবস্থা (মান দেখায় না — সতর্কতা সবসময় দৃশ্যমান) + ঘূর্ণনের ফলাফল,
বাংলা/ইংরেজি দুই লেবেল, অবস্থা পাঠ্য-লেবেলে (রং-মাত্র নয়),
touch target ≥৪৪px, অপেক্ষা/খালি/ত্রুটি আলাদা।

## তথ্য মডেল
`secret_references` (নাম+পরিবেশ unique, vault_ref আকার CHECK,
বর্তমান/আগের সংস্করণ, ঘূর্ণনের অবস্থা; `completed` হলে
`old_revoked_at` বাধ্যতামূলক CHECK) ও `secret_access_log`
(মান-ক্ষেত্র নেই; ফলাফলের CHECK তালিকা) — RLS forced, app
role-এর permissive policy নেই। নিজের down migration শুধু নিজের
দুই টেবিল ফেলে।
