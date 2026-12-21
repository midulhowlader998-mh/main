# ধাপ ৬৬–৭০ — অডিট খাতা: Architect নকশা

## পরিধি ও সীমানা

কে, কোন ভাড়াটে প্রসঙ্গে, কী কাজ করল, ফল কী হলো — গুরুত্বপূর্ণ
ঘটনার অপরিবর্তনীয় নথি ও অনুমোদিত প্রশাসকের অনুসন্ধান। আচরণ-বিশ্লেষণ
বা বিজ্ঞাপন-তথ্য নয়; গোপন মান কখনোই খাতায় নয়। কাজ শুধু
`apps/api/src/modules/audit/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS ও অন্য বিষয়ে
হাত নয়; wiring-এ যা লাগবে তা Coordinator-এর অনুসরণীয় তালিকায়।
গ্রাহক ০, আয় ০, পাইলট ০; ডিজিটাল-সীমা অটল।

বিদ্যমান মডিউল ইতিমধ্যে শক্ত: ভাড়াটে-প্রতি append-only hash-chain
(ঐচ্ছিক keyed HMAC v2), hash-এর আগেই PII/secret redaction
(key+value স্তর), idempotency, cursor pagination ও সৎ গণনা, export
(json/jsonl/csv, formula-injection নিরপেক্ষ), verifyChain
(truncation-পরীক্ষা হয়েছে কিনা সৎভাবে বলে), retention prefix-purge
+ anchor + legal hold, kill-switch-এ লেখা বন্ধ কিন্তু পড়া চলমান,
PostgreSQL adapter ও migration 0001 (append-only trigger, RLS) +
0002 (kill-switch history deny-all)। এগুলো আবার বানানো হয় না;
নিচের প্রমাণিত ফাঁকগুলো বন্ধ হয়।

## প্রমাণিত ফাঁক (probe চালিয়ে, কোড বদলের আগে)

১. **বাধ্যতামূলক ঘটনার তালিকা নেই:** কোন ঘটনা অবশ্যই লিখতে হবে
তার কোনো catalog নেই, কোনটি খাতায় আছে/নেই গোনার পথ নেই —
DoD-র "তালিকা ধরে গণনাসহ প্রমাণ" অসম্ভব ছিল। বাংলা/ইংরেজি
প্রদর্শন-স্তর ও audit-owned route টেবিলও নেই (ধাপ ৬৮)।
২. **Idempotent retry ভাঙে:** `occurredAt` না দিলে retry-তে ঘড়ির
নতুন সময় আগের সঙ্গে না মিলে `IDEMPOTENCY_CONFLICT` — অর্থাৎ
সৎ retry-ই ব্যর্থ। উল্টোদিকে একই key-তে ভিন্ন `context`
(requestId) দিলে নীরবে duplicate। Duplicate উত্তরে
`redactions` ক্ষেত্রও নেই (আকার অসঙ্গত)।
৩. **খাতা ভরানো (flood) আটকায় না:** এক actor এক মুহূর্তে ৫০০০
entry লিখেছে, কোনো সীমা নেই (ধাপ ৭০-এর অপব্যবহার)।
৪. **ভূমিকা যাচাই সার্ভিস স্তরে নেই:** `query/export/get/head/
verify`, legal hold, retention, kill-switch — যেকোনো caller
যেকোনো ভাড়াটের খাতা পড়তে/বদলাতে পারে। HTTP wiring gate করে,
কিন্তু সার্ভিস নিজে ভূমিকা জানেই না — defense-in-depth নেই।
৫. **Legal hold অখণ্ডতা নেই:** চলমান hold অন্য কেউ নীরবে
overwrite করে; hold না থাকলেও release "সফল" (`released: null`)
— ভুয়া সাফল্য। `by`/`reason` যেকোনো পাঠ্য (১ অক্ষরও চলে)।
৬. **Redaction ফাঁক:** `auth`, `verificationCode`, `resetCode`,
`magicLink`, `sshKey`/`signingKey`/`encryptionKey`/`masterKey`
key ফাঁস হয়; PEM private-key ব্লক, URL-এর ভেতরের password,
"verification code is 482913" মান হিসেবে থেকে যায়; metadata-র
**key নিজেই** email/phone হলে (`{"victim@example.com": "x"}`)
তা হুবহু জমে ও `redactedPaths`-এও ফাঁস হতে পারে।
৭. **Secret-আকারের পরিচয়:** JWT বা `sk-…` key `actorId` হিসেবে
জমে; `context.requestId`-তে email, `correlationId`-তে API key
হুবহু জমে (context redaction-এর বাইরে)।
৮. **আকার যাচাই দুর্বল:** `changes` যেকোনো মুক্ত পাঠ্য (before/
after আকার নয়); metadata-তে নিয়ন্ত্রণ/BiDi অক্ষর ঢোকে;
query filter-এর মান যাচাই হয় না (খালি `actionPrefix` সব মেলে,
বস্তু-আকারের `actorId` নীরবে খালি ফল); `get(seq=1.5)` নীরবে null।
৯. **Store load জাল নথি নেয়:** অন্য ভাড়াটের entry, duplicate
seq — `load()` যাচাই ছাড়াই নেয় এবং query তা পরিবেশন করে
(verify ধরলেও পড়ার পথে সতর্কতা নেই)।
১০. **DB স্তরে:** redaction backstop শুধু শীর্ষ-স্তরের key দেখে
(nested/compound ফাঁস), context-এর key allowlist নেই, reason
দৈর্ঘ্য ও secret-আকারের actor-এর বিধি নেই, outcome filter-এর
index নেই।

## সিদ্ধান্ত

### বাধ্যতামূলক ঘটনা (ধাপ ৬৬–৬৭)

`catalog.js`-এ `MANDATORY_AUDIT_EVENTS`: ২৬টি action, প্রতিটির
category ও বাংলা/ইংরেজি বিবরণ (identity, rbac, tenant, billing,
data, audit, security)। `service.mandatoryCoverage(tenantId,
{viewer})` সংরক্ষিত chain-এ প্রতিটির উপস্থিতি/গণনা ও অনুপস্থিত
তালিকা সৎভাবে দেয় — এটি **উপস্থিতির প্রমাণ, নির্গমনের প্রমাণ
নয়**: সব মডিউল সত্যিই ঘটনা পাঠায় কিনা wiring-এর কাজ
(Coordinator অনুসরণীয়)। ব্যর্থ/অস্বীকৃত চেষ্টা `outcome:
failure|denied` হিসেবে একই পথে লেখা হয়; অবৈধ append নিজে
লেখা হয় না (অবিশ্বস্ত ইনপুট দিয়ে খাতা ভরানোই আক্রমণ) — তবে
rate-limit লঙ্ঘন একবার `audit.rate_limited` denied entry হিসেবে
জমে (নিচে)।

### ভূমিকা সার্ভিস স্তরেও (ধাপ ৬৭, ৭০)

পড়ার পথে ঐচ্ছিক `viewer: {accountId, role, tenantId}`:
`tenant_admin/tenant_owner/auditor` শুধু নিজের ভাড়াটে,
`platform_auditor/platform_ops/super_admin/system` যেকোনো
ভাড়াটে; export-এ সংকীর্ণ তালিকা (platform_ops নয়)।
Legal hold/retention-এ ঐচ্ছিক `actorRole`, kill-switch-এ ঐচ্ছিক
`actorRole` (ops/super_admin/system)। Wiring এখনো viewer/role
পাঠায় না বলে অনুপস্থিতিতে পুরোনো আচরণ থাকে (HTTP permission
gate-ই তখন সীমানা) — সৎ সীমা, Coordinator wiring-এ পাঠালেই পূর্ণ
হয়। নতুন audit-owned `routes.js` সবসময় viewer/role পাঠায়,
ভাড়াটে ও actor শুধু session (`ctx`) থেকে, body/query থেকে
কখনো নয়, এবং **append route নেই** (HTTP দিয়ে অডিট প্রমাণ জাল
করা যাবে না — বিদ্যমান wiring-এর সিদ্ধান্তই রাখা)।

### Flood সীমা (ধাপ ৭০)

Per-(tenant, actor) sliding window: default মিনিটে ১২০০ append,
per-tenant মিনিটে ১০০০০ (configurable; `null` দিলে বন্ধ, সচেতন
সিদ্ধান্ত হিসেবে)। Idempotent duplicate সীমায় গোনা হয় না।
লঙ্ঘনে `RATE_LIMITED` + `retryAfterMs`; window-প্রতি প্রথম
লঙ্ঘন একবার system `audit.rate_limited` denied entry হিসেবে জমে
(সীমা এড়িয়ে, নইলে প্রমাণই থাকত না), পরেরগুলো entry ছাড়া
প্রত্যাখ্যান — নইলে আক্রমণকারী denied entry দিয়েই খাতা ভরাত।
সীমা in-memory: বহু-instance-এ ভাগ হয় না, host/DB limiter
Coordinator-এর — ভান করা হয় না।

### Idempotency ও hold অখণ্ডতা (ধাপ ৬৯)

`occurredAt` না দিলে retry-তে সময় তুলনা হয় না (সার্ভার-সময়
প্রতিবার বদলায়); দিলে হুবহু মিলতে হবে। তুলনায় `context`
(request/correlation/ipHash) ও canonical metadata/changes থাকে;
duplicate উত্তরে `redactions` থাকে। Legal hold চলমান থাকলে
আবার set `LEGAL_HOLD_EXISTS`, hold ছাড়া release
`NO_LEGAL_HOLD` — ভুয়া সাফল্য নয়। `by` ছদ্ম-পরিচয় হতে হবে,
`reason` ছাঁটা ৪–১০০০ অক্ষর, নিয়ন্ত্রণ/BiDi নয় (kill-switch-এও;
history সর্বোচ্চ ১০০০, বাদ পড়লে `droppedHistory` গণনা থাকে)।

### Redaction ও আকার (ধাপ ৬৯–৭০)

নতুন key-stem/segment: `verificationcode`, `resetcode`,
`recoverycode`, `backupcode`, `magiclink`, `passphrase`,
`session`, segment হিসেবে `auth`, `bearer`, `key` (অর্থাৎ
`signingKey` জাতীয় সব; `monkey`/`author` আটকায় না)। মান-স্তরে
PEM ব্লক, URL credential, IBAN-আকার, code-বাক্যের সংখ্যা।
Metadata key নিজে PII/secret-আকারের হলে key-টাই
`[REDACTED:key]` হয়, path-এও আসল key থাকে না।
`actorId/resourceId/requestId/correlationId/idempotencyKey`
secret-আকারের (JWT/API-key/Bearer) হলে প্রত্যাখ্যান।
`changes` শুধু field → `{before?, after?}`; metadata/changes-এ
নিয়ন্ত্রণ (tab/newline ছাড়া) ও BiDi অক্ষর প্রত্যাখ্যান।
Query filter মান যাচাই হয় (অ-শূন্য পাঠ্য, action আকার, PII
filter প্রত্যাখ্যান); `get` seq ধনাত্মক পূর্ণসংখ্যা না হলে
`VALIDATION`। Store `load`/`restoreSnapshot` ভাড়াটে-মিল,
duplicate/অক্রমিক seq ও আকার যাচাই করে; hash বিশ্বাস এখনো নয়,
`verify()`-ই প্রমাণ।

### পর্দা ও API মিলন (ধাপ ৬৮)

`presentation.js`: query ফল থেকে বাংলা/ইংরেজি মোবাইল-সারি
(সময়, actor, action, ফলাফলের label, redacted-নোট), খালি অবস্থায়
সৎ বার্তা (নমুনা তথ্য নয়), `hasMore`/মোট গণনা API-র হুবহু।
`presentEntry` বিস্তারিত: metadata/changes (আগেই redacted)
সহ, কোন ক্ষেত্র redacted ছিল তা বলা থাকে। দুই ভাষায় একই তথ্য।
`routes.js` উপরে বর্ণিত; এই টেবিল এখনো shared wiring-এ বসানো
হয়নি — বসানো ও OpenAPI Coordinator-এর কাজ, দাবি করা হয় না।

### Migration 0003

0001/0002 বদলানো হয় না। 0003: nested/compound-key deep
redaction backstop constraint, context key allowlist
(requestId/correlationId/ipHash), metadata/changes আকার সীমা,
reason দৈর্ঘ্য (hold/anchor/kill-switch), secret-আকারের
actor/resource/idempotency CHECK, outcome index। Down উল্টোটা
করে। জীবন্ত PostgreSQL-এ চালানো হয়নি — স্থির পাঠই প্রমাণ।

## হুমকি ও উত্তর (Security নকশা-পর্যায়)

| হুমকি | উত্তর |
|---|---|
| নথি বদল/মোছা | append-only API-হীনতা, hash-chain (keyed ঐচ্ছিক), DB trigger, retention anchor, load আকার-যাচাই |
| গোপন মান জমা | hash-আগে redaction (key/value/key-নাম), secret-আকারের পরিচয় প্রত্যাখ্যান, DB deep backstop |
| অন্য ভাড়াটের খাতা | tenant-বাঁধা সব পথ, viewer ভাড়াটে-মিল, RLS, route-এ session-ভাড়াটে |
| অনুমতিহীন অনুসন্ধান/export | viewer/actorRole যাচাই, export সংকীর্ণ ভূমিকা, route default-deny `can()` |
| খাতা ভরিয়ে থামানো | per-actor/tenant rate limit, আকার সীমা, একবারই denied নথি |
| জাল প্রমাণ ঢোকানো | HTTP append route নেই, idempotency conflict, chain fork প্রত্যাখ্যান |
| hold সরিয়ে মোছা | hold overwrite/release অখণ্ডতা, legal hold-এ purge সম্পূর্ণ বন্ধ, ভূমিকা যাচাই |

অবশিষ্ট ঝুঁকি (সৎ): wiring viewer/role না পাঠানো পর্যন্ত
সার্ভিস-স্তরের ভূমিকা-যাচাই ঐচ্ছিক; সব মডিউল বাধ্যতামূলক ঘটনা
সত্যিই পাঠায় কিনা এই ধাপে প্রমাণিত নয়; rate limit
in-memory; keyed chain-এর key host-কে দিতে হবে; জীবন্ত
DB/HTTP-তে নতুন পথ Coordinator wiring-এর আগে প্রমাণিত নয়।

## Coordinator অনুসরণীয় (এই ধাপে করা হয়নি)

১. Wiring-এ audit পড়া/export/hold/retention/kill-switch ডাকে
viewer/actorRole পাঠানো (বা `routes.js` টেবিল গ্রহণ) ও OpenAPI-তে
coverage route। ২. প্রতিটি মডিউল থেকে ২৬টি বাধ্যতামূলক ঘটনার
নির্গমন বসিয়ে coverage দিয়ে গুনে প্রমাণ। ৩. Migration 0003
জীবন্ত DB-তে চালিয়ে যাচাই। ৪. বহু-instance rate limit ও
chainKey/ipHashKey host config-এ।
