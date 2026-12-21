# ধাপ ৪১–৬৫ — Coordinator wiring merge QA

পরিধি: পাঁচটি বিষয়ের (subdomain ৪১–৪৫, reserved names ৪৬–৫০,
profile ৫১–৫৫, photo upload ৫৬–৬০, reputation ৬১–৬৫) shared
wiring জীবন্ত পথে বসানো ও গোনা প্রমাণ। বিষয়ভিত্তিক code-level
ফল আগের প্রতিবেদনে: subdomain ৫৫/৫৫, reserved ২১/২১, profile
৩০/৩০, photo ৩০/৩০ (live provider blocked), reputation ৪৭/৪৭।
Wiring QA (`steps-0041-0065-wiring-qa.md`) ও Security
(`steps-0041-0065-wiring-security.md`) প্রথমে ফেরত দিয়ে
সংশোধনের পর চূড়ান্ত পুনঃযাচাইয়ে পাস দিয়েছে (QA ২৭/২৭,
Security P1/P2 খোলা ০)। এই merge-এ সেই সংশোধনের ওপর বাকি
P3 ফাঁকগুলোও বন্ধ করা হয়েছে। Push করা হয়নি।

গ্রাহক ০, আয় ০, পাইলট ০।

## রায়: পাস (code + in-memory HTTP স্তরে)

### বসানো wiring (জীবন্ত পথে)

- **Reserved names একটিমাত্র যৌথ গেট** (`ReservedNamesService`):
  tenant slug, institution তৈরি ও rename, handle নিবন্ধনের দুই
  পথই (`POST /auth/register` ও alias `POST /identity/accounts`),
  subdomain `reservedChecker`, আর পুরোনো
  `POST /domains/reserved` পথ — শেষেরটি এখন joint তালিকায়
  forward হয় (`onReservedNameAdded`), boot-এ আগের domains
  dynamic নামগুলোও joint তালিকায় sync হয়, তাই similarity
  variant-ও (`domprobe1`, `Domprobe School`) সব পথে আটকায়,
  শুধু exact match নয়। Availability oracle দুটোই সৎ:
  `GET /identity/handles/:handle` ও
  `GET /tenants/slug-check/:slug` reserved/dynamic নামে
  `available: false` বলে।
- **Route mount:** reserved-names ৪টি route
  (`platform.reserved_names.manage` RBAC catalog-এ, sensitive,
  delegatable নয়), profile route পুরোনোটি বদলে
  (`/identity/profile`, `/identity/profiles/:handle`,
  admin profile), avatar route (`/profile/avatar`,
  `/accounts/:id/avatar`, POST-এ per-route
  `bodyLimitBytes: AVATAR_BODY_LIMIT_BYTES`), reputation
  explanation (`/reputation/me/explanation`,
  `/reputation/subjects/:id/explanation`) সঙ্গে
  moderate/dispute/kill-switch-এ `actorRole` ও
  sanction/content_removed-এ আবশ্যক reason forward।
- **Profile পোর্ট:** `sharesTenant` tenant membership থেকে
  derived (দুজনেই ওই tenant-এর সদস্য হলেই literal true),
  `avatarPort` avatar wiring থেকে; public avatar route
  profile-এর `avatarVisibility` মানে (private/members হলে
  anon-এ URL যায় না)।
- **Subdomain স্তর:** পুরোনো slug handler জীবন্ত পথে নেই
  (`infra-wiring.js`/`wiring.js`-এ
  claimSlug/checkSlug/renameSlug/releaseSlug/suggestSlugs/
  getTenantSlug ডাক ০টি); `authorize` পোর্টে read/check যেকোনো
  সদস্য, mutation owner/admin; global host binding প্রতি
  request-এ (`TENANT_HOST_MISMATCH` 403), tenant-host উত্তরে
  `cache-control: private, no-store` + `vary: Host` সত্যিই
  response-এ; reserved base-এ lookalike suggestion
  (`wallet` → `wallet-school`) দেওয়া হয় না।
- **Header সুরক্ষা:** `result.headers`/`err.headers` allowlist
  (`cache-control|vary|retry-after|ratelimit-*|www-authenticate`),
  `cache-control`-এর মান শুধু private/no-store/no-cache —
  handler উত্তর shared-cacheable করতে পারে না। 413 উত্তরে
  `connection: close` (অর্ধেক-পড়া body-র socket পুনর্ব্যবহার
  নয়)।
- **OpenAPI:** regenerate করা — **১০৩৩ operation** (৫৪৪ আসল
  body schema, ৪৮৯ envelope-only), **৮৮৯ path, ৪০ module**,
  ৬,১৭১,৪৬৬ byte; `openapi:check` drift ছাড়া পাস।
- **pg-proof scope গণনা:** ৪০টি module scope + platform শেষে
  = **৪১ scope**; test-এর শিরোনাম ও assertion একই গণনায়
  (আগের ৪১ বনাম ৪০ অমিল নেই)।

### গোনা প্রমাণ

| যাচাই | ফল |
|---|---|
| জীবন্ত HTTP smoke probe (নিজে লেখা, `/tmp`, আসল `createWiredApp`, rootDomain `example.com`, raw Host header) | **৪৯/৪৯ পাস** |
| নতুন regression test `steps-0041-0065-merge.test.js` | ২/২ পাস |
| পুরো repo `npm test` | **২৪৯৬/২৪৯৬ পাস**, ০ ব্যর্থ, ০ skipped |
| `npm run typecheck` | পাস (exit 0) |
| `npm run openapi:check` | পাস, drift ০ |

Probe-এ যা জীবন্ত প্রমাণিত: দুই register পথেই catalog +
dynamic + domains-dynamic নাম 422; tenant slug/institution/
rename গেট; slug-check ও handle oracle সৎ; subdomain check
reserved + cache header, reserved claim আটকানো, বৈধ claim 201
`servableViaDns: false`; অন্য tenant-এর host-এ session 403,
নিজের host-এ 200 + `vary: Host`; profile-এ email ফাঁস নেই,
`avatarUrl` PATCH 403, pending public profile 404; avatar
১.২ MB body handler-এ পৌঁছায় (413 নয়), provider ছাড়া সৎ
503 `blocked_*`, অন্য route-এ ১.২ MB এখনো 413; reputation
reason ছাড়া sanction 400, member sanction 403, ops sanction
201, subject explanation-এ reason আছে কিন্তু actor-এর id
নেই, অন্যের explanation 403; reserved তালিকা non-ops 403,
ops 200।

একটি বিদ্যমান test-এর প্রত্যাশা বদলানো হয়েছে সৎ কারণে:
`infra-wiring.test.js`-এ domains পথে যোগ করা নাম joint
route-এ আবার যোগ এখন duplicate (200, `duplicate: true`) —
আগের 201 প্রত্যাশা দুই-তালিকা আচরণের ছিল।

## সৎ সীমা (blocked, পাস বলে চালানো নয়)

- **DNS/TLS:** আসল domain/wildcard DNS/TLS নেই;
  `dnsState: wildcard_dns_unproven`, `servableViaDns: false`।
  Host যাচাই header স্তরে প্রমাণিত, জীবন্ত DNS নয়।
- **Avatar provider:** storage/processor/scanner নেই; live
  upload সৎভাবে `blocked_*` 503, publish প্রমাণিত নয়
  (test-double দিয়ে যুক্তি আগের বিষয়-QA-তে প্রমাণিত)।
- **PostgreSQL:** আসল DB-তে migration/hydrate/লেনদেন
  প্রমাণিত নয়; সব probe in-memory, pg-proof শুধু
  orchestration (DATABASE_URL ছাড়া exit 2, proof pending)।
- বর্ণনামূলক suffix-ওয়ালা subdomain (`wallet-school`,
  `domprobe-school`) নকশা অনুযায়ী claimable — suggestion-এ
  দেওয়া হয় না, কিন্তু সরাসরি claim গেটে আটকায় না; এটি
  সচেতন নকশা-সিদ্ধান্ত, লুকানো ফাঁক নয়।
- Reserved তালিকা পড়া `platform.audit.read`-এ খোলে
  (auditor পড়তে পারে) — নকশার সিদ্ধান্ত, বদলাতে হলে
  আলাদা সিদ্ধান্ত লাগবে।
- Rate limit বন্ধ রেখে probe; enumeration-এর হার-সীমা এই
  যাচাইয়ের বাইরে।

গ্রাহক ০, আয় ০, পাইলট ০।
