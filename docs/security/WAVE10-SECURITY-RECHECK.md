# Wave 10 — P0/P1 ফিক্স রিচেক ও বাকি তালিকা (Security Recheck)

- **Snapshot:** 2026-12-20, 11:33 UTC (17:33 Asia/Dhaka); repo-তে 668 ফাইল। অডিট চলার সময় অন্য wave ফাইল বদলাচ্ছিল (web, db, tenant/identity/rbac wiring helper 11:32 UTC পর্যন্ত), তাই line number এই snapshot-এর; পরে সরতে পারে।
- **পরিধি:** Wave 8 অডিটের (`WAVE8-SECURITY-AUDIT.md`) শুধু **P0 (SEC-01…06) + P1 (SEC-07…17) = 17টি**। P2/P3 (SEC-18…34) এই রিচেকে নেই।
- **পদ্ধতি:** প্রতিটি দাবি কোড পড়ে যাচাই + সংশ্লিষ্ট 9টি test ফাইল চালানো (**168/168 pass**: server security+server, rbac, files, reputation, sso, exam, wallet, billing) + বাকি ফাঁকগুলোতে ছোট probe চালিয়ে প্রমাণ (RBAC union-grant, SSO code-survival, permission registration, DB TLS default, rate-limit bucket)। কোনো কোড বদলানো হয়নি; এই ফাইলটাই একমাত্র লেখা (`docs/security/`)।
- **রায় এক লাইনে:** 17টির মধ্যে **5টি কোডে বন্ধ** (SEC-03, 04, 06, 07, 16 — তবে কোনোটাই live-wired নয়), **6টি আংশিক** (SEC-01, 05, 08, 10, 14, 15), **6টি খোলা** (SEC-02, 09, 11, 12, 13, 17)। **কোনো domain module এখনো server-এ wired নয়, auth verifier/checker default-এ নেই** (`server.js`-এর `createApp` default `authVerifier=null, permissionChecker=null`, main-এ কোনো `registerModule` নেই) — তাই "বন্ধ" মানে ফাঁকটা কোডে বন্ধ, live প্রমাণ নয়। টাকা/auth live করার আগে নিচের বাকি তালিকা শেষ করা বাধ্যতামূলক।

| ID | অবস্থা | এক লাইনে |
|---|---|---|
| SEC-01 permission enforcement | আংশিক | Server deny-by-default করে; কিন্তু একক catalog নেই — wallet/billing-এর colon permission register-ই হয় না |
| SEC-02 actor boundary | **খোলা** | Server ctx আছে, কিন্তু 29/39 মডিউলে route নেই, বাকিদের actor আকার মেলে না |
| SEC-03 wallet payout body-trust | বন্ধ (কোডে) | Body flag উপেক্ষিত; step-up/destination actor থেকে — কিন্তু actor-এ ওই field কেউ বসায় না |
| SEC-04 cookie + CSRF | বন্ধ (server স্তরে) | `__Host-` cookie + CSRF token + Origin + webhook exact-mode; identity route wired নয় |
| SEC-05 RBAC temp admin | আংশিক | একক assignment-এর ফাঁক বন্ধ; **union + revoke ফাঁক probe-এ প্রমাণিত বাকি** |
| SEC-06 billing trial | বন্ধ (কোডে) | Seller-set, সর্বোচ্চ 90 দিন, account+product প্রতি একবার |
| SEC-07 files tenant-visible write | বন্ধ (service স্তরে) | Write owner-or-admin; `isAdmin` host-asserted (SEC-02-এর ওপর নির্ভর) |
| SEC-08 reputation credential | আংশিক | Empty secret/exp/2-part বন্ধ; iss/aud/sub যাচাই ঐচ্ছিক, secret মাত্র ≥16 অক্ষর |
| SEC-09 DB TLS | **খোলা** | Remote host-এও default `disable` (probe-এ প্রমাণিত), `require` = যাচাই ছাড়া |
| SEC-10 SSO | আংশিক | Introspection + consent expiry বন্ধ; **code revoke হয় না (probe-এ প্রমাণিত)**, state/prompt=login বাকি |
| SEC-11 tenant review/suspension | **খোলা** | প্রায় অপরিবর্তিত |
| SEC-12 identity verification/recovery | **খোলা** | প্রায় অপরিবর্তিত; শুধু server IP rate-limit কিছুটা ঢাকে |
| SEC-13 RLS | **খোলা** | সংখ্যা হুবহু আগের: 224 table-এর 69টিতে RLS, FORCE 17 |
| SEC-14 auto_push secret scan | আংশিক | Content scan আছে কিন্তু মাত্র 6 pattern; symlink reject নেই |
| SEC-15 rate-limit | আংশিক | Global + auth bucket আছে; SSO/webhook/invite/slug শুধু global-এ, per-account নেই |
| SEC-16 exam answer-key | বন্ধ (service স্তরে) | Author view-এ staff actor লাগে; `actorRole` host-asserted (SEC-02) |
| SEC-17 idempotency scope | **খোলা** | এখনো tenant-স্তরে, actor-স্তরে নয় |

---

## P0 রিচেক (SEC-01…06)

### SEC-01 · আংশিক — enforcement আছে, catalog নেই
বন্ধ অংশ: permission grammar (`permissions.js`) — `public` / `public:signature-verified` (exact, prefix নয়) / `authenticated` / dotted code; বাকি সব registration-এ reject। Dotted code-এ RBAC checker বা session-এর exact grant লাগে, checker throw করলেও 403 (fail-closed), wildcard grant কিছু দেয় না, `tenant.*`-এ session-bound tenantId বাধ্যতামূলক। Router/registry atomic registration-ও করে।
বাকি: (ক) **একক catalog নেই** — RBAC catalog-এ মাত্র 43টি `platform.*`/`tenant.*` code; community/earning/learning-এর dotted code RBAC-তে `unknown_permission` (fail-closed, কিন্তু কাজও করবে না)। (খ) **Wallet/billing register-ই হয় না**: তাদের permission colon-আকারের (`wallet:ops`, `billing:read` — `wallet/service.ts:49-55`, `billing/service.ts:54-61`), probe-এ router reject করেছে। Learning-এর `permission: null` route-ও reject। (গ) ভুল বানানের dotted code (`learning.corse.read`) register হয় — তবে grant মিলবে না বলে 403-ই আসবে, bypass নয়। (ঘ) Default app-এ verifier/checker/wiring কিছুই নেই, তাই enforcement live নয়।
**বাকি কাজ:** সব মডিউলের permission এক catalog-এ আনা (colon → dotted), অজানা code-এ registration fail, তারপর verifier+checker সহ wiring।

### SEC-02 · খোলা — auth boundary এখনো অনির্ধারিত
Server এখন handler-কে `actor {accountId, tenantId, permissions}` দেয় (`server.js:316`), registry handler-module-কে `actorId/tenantId/permissions/actor` দেয় — আগের চেয়ে ভালো। কিন্তু: (ক) **29/39 মডিউলে route ফাইলই নেই** (admission, ads, ai, analytics, attendance, audit, automation, booking, books, chat, courses, creator, developer, domains, exam, fees, files, freelance, institution, jobs, language, miniapps, notifications, payments, portfolio, reputation, search, shop, site-builder); তাদের service এখনো `actorId/tenantId/isOps/isAdmin/actorRole` ইনপুট বিশ্বাস করে (ads/shop/courses/files/reputation-এ স্পষ্ট)। (খ) Route-ওয়ালা 10টির actor আকার server ctx-এর সঙ্গে মেলে না: community/earning চায় `ctx.actorId` + `ctx.roles`, learning চায় `req.actor.roles`, support চায় `actorRole`, sso চায় `authUserId`, billing/wallet চায় `req.actor.requestId` সহ colon permission — server এগুলোর কোনোটাই দেয় না। (গ) `tenantId/permissions` কোথা থেকে আসবে তার কোড নেই: `identity.authenticate()` শুধু `{accountId, sessionId}` ফেরত দেয়; session → tenant membership → RBAC permissions বানানোর একক জায়গা এখনো নেই (11:32-তে যোগ হওয়া `membershipRole`/`hasAccount`/`syncTenantMembership` helper সেই পথের শুরু, wiring নয়)।
**বাকি কাজ:** একটাই `ActorContext` নির্মাণ (session → account → tenant membership → RBAC), প্রতিটি মডিউলের route-এ সেই আকার বাধ্যতামূলক, body/header থেকে actor/tenant/role কখনো নয়। এটা ছাড়া কোনো মডিউল wire করা যাবে না।

### SEC-03 · বন্ধ (কোডে) — body-trust গেছে, populate বাকি
`wallet/routes.ts` payout-এ body-র `stepUpVerified`/`destinationOwnershipVerified` পড়েই না; service (`wallet/service.ts` `assertPayoutVerification`) actor-এর `stepUpVerifiedAt` (default ≤5 মিনিট, future-dated-ও reject) ও `verifiedPayoutDestinationRefs`-এ exact destination মিল চায়। Test-এ body-flag regression আছে।
বাকি (SEC-02-এর অংশ): ওই দুই field actor-এ বসানোর কোড কোথাও নেই (শুধু test/type/service-এ আছে), server actor-এ field দুটো নেই, wallet route colon permission-এর কারণে register হয় না। ফলে payout এখন fail-closed/অচল, bypass নয় — কিন্তু live করতে হলে step-up (password/passkey) ও destination verification-এর আসল প্রবাহ বানাতে হবে।

### SEC-04 · বন্ধ (server স্তরে) — cookie/CSRF আছে, wiring বাকি
`session.js`: `__Host-session` HttpOnly+Secure+SameSite=Lax, `__Host-csrf` (JS-readable), CSRF token = session-bound HMAC, constant-time যাচাই। `server.js`: handler-এর `setSessionToken`/`clearSessionCookie` সত্যিই `Set-Cookie` হয়, cookie-auth write-এ `x-csrf-token` বাধ্যতামূলক, cross-origin write Origin allowlist ছাড়া 403, webhook `public:signature-verified` exact-mode-এ CSRF/auth দুটো থেকেই ছাড় (handler signature যাচাই করে)। Registry handler-module-এর cookie directive-ও পাস করে।
ছোট বাকি: public write-এ (login/register) CSRF token লাগে না, Origin header না থাকলে Origin check-ও হয় না (login-CSRF-এর সরু পথ; SameSite=Lax কিছুটা ঢাকে)। Identity route wired নয় বলে আসল login-এ cookie এখনো প্রমাণিত নয় — wiring-এর পর browser-এ login→cookie→CSRF write→logout পুরো প্রবাহ যাচাই করতে হবে।

### SEC-05 · আংশিক — মূল ফাঁক বন্ধ, union + revoke বাকি (probe-প্রমাণিত)
বন্ধ অংশ: একক granting assignment দিয়ে স্থায়ী/লম্বা grant আর হয় না — permanent grant-এ permanent source, expiring grant source-এর মেয়াদের ভিতরে (`rbac/service.js` assignRole)। Custom role expand-এও permanent cover লাগে।
বাকি, probe দিয়ে প্রমাণিত: (ক) **Union ফাঁক** — actor-এর স্থায়ী `tenant_admin` (rbac.assign আছে) + 1 দিনের `tenant_owner` থাকলে সে সহযোগীকে **স্থায়ী `tenant_owner`** দিতে পেরেছে (`expiresAt=null`): subset গোনা হয় সব assignment মিলিয়ে, মেয়াদ দেখা হয় শুধু assign-বহনকারী assignment-এর। (খ) **Revoke-এ rank/subset নেই** — `tenant.rbac.revoke` ধারী admin আসল owner-কে revoke করতে পেরেছে (আরেকজন owner থাকায় last-holder guard আটকায়নি)।
**বাকি কাজ:** grant-এর প্রতিটি permission-এর source assignment-এর মেয়াদ ≥ grant-এর মেয়াদ (বা একটাই assignment পুরো set + assign বহন করবে); revoke-এ target-এর permission actor-এর subset হতে হবে / owner-super-admin revoke শুধু সমান-বা-উঁচু rank থেকে।

### SEC-06 · বন্ধ (কোডে)
Buyer-এর `trialDays` উপেক্ষিত; trial আসে seller-set `price.trialDays` থেকে, সর্বোচ্চ 90 দিন (`MAX_TRIAL_DAYS`), one-time price-এ trial নয়। একই account+product-এ দ্বিতীয় trial হয় না (`trialEndsAt` স্থায়ী record, cancel করে আবার নিলেও `incomplete` → টাকা দিতে হবে)। Test আছে।
নোট: payment-method ছাড়াই trial মেলে (নীতিগত সিদ্ধান্ত হলে ঠিক আছে), নতুন account/tenant/productRef-এ আবার trial সম্ভব — abuse ঠেকাতে চাইলে সেটা আলাদা নীতি। Billing route colon permission-এর কারণে এখনো register হয় না (SEC-01)।

## P1 রিচেক (SEC-07…17)

### SEC-07 · বন্ধ (service স্তরে)
`files/service.js`-এ `#writable()` — complete/abort/delete/signed-link issue+revoke সব owner-or-admin, tenant-visibility শুধু read দেয়। Test আছে (same-tenant non-owner read পারে, write পারে না)।
বাকি: `isAdmin` এখনো caller-এর boolean — host-কে session/RBAC থেকে বের করতে হবে (SEC-02); files-এর route নেই। `recordScanResult`-এর `signatureVerified` boolean-ও একই ধরনের host-asserted।

### SEC-08 · আংশিক
বন্ধ: verify-তেও secret বাধ্যতামূলক (≥16 অক্ষর, নইলে `secret_not_configured`), `exp` বাধ্যতামূলক, ঠিক 2 অংশ, future `iat` reject, constant-time signature।
বাকি: `expectedSubject/Issuer/Audience` ঐচ্ছিক — caller না দিলে যাচাই হয় না; sign-এর payload-এ `iss/aud` থাকেই না (শুধু `sub`), production-এ verify-এর কোনো caller নেই। Secret-এর ন্যূনতম মাত্র 16 অক্ষর। `exportCredential`-এর `ttlMs` caller-দেওয়া, ঊর্ধ্বসীমা নেই।
**বাকি কাজ:** iss/aud/sub বাধ্যতামূলক করা, secret ≥32 অক্ষর, ttl cap।

### SEC-09 · খোলা — অপরিবর্তিত (probe-প্রমাণিত)
`packages/db/src/config.js`: `sslMode` না দিলে `disable` — probe-এ remote host (`db.example.com`) দিয়েও default `disable` এসেছে, অর্থাৎ password সহ plaintext। `require` = `rejectUnauthorized:false` (MITM সম্ভব)। শুধু `verify-full`-এ certificate যাচাই।
**বাকি কাজ:** non-loopback host-এ default `verify-full`; `disable` শুধু loopback-এ স্পষ্টভাবে; `require`-কে হয় বাদ, নয় সতর্কসহ।

### SEC-10 · আংশিক — introspection/consent বন্ধ, code বেঁচে থাকে (probe-প্রমাণিত)
বন্ধ: introspection শুধু token-এর নিজের confidential client বা trusted resource server (অন্যের token-এ `active:false`, oracle নেই); consent per-scope expiry (default 180 দিন), scope বাড়ালে/মেয়াদ শেষ হলে নতুন consent।
বাকি, তিনটাই probe-এ token মিলেছে: (ক) consent revoke-এর পর আগের code exchange করে token পাওয়া গেছে; (খ) client disable→enable-এর পর পুরনো code চলেছে (comment বলে code revoke হয়, কোডে শুধু token revoke হয়); (গ) allowedScopes সরু করার পরও পুরনো code আগের বড় scope-এর token দিয়েছে। Exchange-এর সময় consent/allowedScopes পুনঃযাচাইও হয় না। এছাড়া `state` এখনো ঐচ্ছিক (`stateMissing` flag মাত্র), `prompt=login` উপেক্ষিত (prior consent থাকলে সরাসরি code — probe-এ প্রমাণিত), GET authorize-এ prior consent-এ code issue হয়।
**বাকি কাজ:** disable/revoke-consent/scope-narrow-এ code-ও revoke (বা exchange-এ consent+scope পুনঃযাচাই); `state` বাধ্যতামূলক; `prompt=login`-এ reauth।

### SEC-11 · খোলা — প্রায় অপরিবর্তিত
`tenant/service.ts`: `activate()` এখনো tenant-এর `tenant:settings` ধারী (admin) নিজেই করতে পারে (route-এ activate নেই, service-এ আছে); `suspend/reactivate` শুধু owner-এর `tenant:suspend` — ops abusive tenant আটকাতে পারে না, owner নিজের suspension নিজেই তুলতে পারে। `maxMembers` service input-এ এখনো ঊর্ধ্বসীমা ছাড়া client-দেওয়া (route পাস করে না, তাই HTTP দিয়ে এখন ঢোকে না — কিন্তু plan limit-এর বাঁধন নেই)। `addMember` target-এর সম্মতি/invite ছাড়াই যেকোনো accountId যোগ করে। Tenant তৈরির quota/rate নেই — slug squatting সম্ভব।
**বাকি কাজ:** activate/suspend/reactivate platform permission-এ, maxMembers plan থেকে, invite-accept প্রবাহ, তৈরির quota।

### SEC-12 · খোলা — প্রায় অপরিবর্তিত
`identity/service.ts`: verification token বানিয়ে mail পাঠানো হয় কিন্তু সংরক্ষণ হয় না, verify endpoint নেই — email কখনো verified হতে পারে না। Recovery-তে একসঙ্গে অনেক token বৈধ, পুরনো বাতিল হয় না, reset-এর পর বাকিগুলোও বাতিল হয় না; mailer fail হলে existing account-এ `delivery:"failed"`, অজানা email-এ `"queued"` — enumeration oracle। Register-এ duplicate email/phone/handle আলাদা error। `avatarUrl` যাচাই ছাড়া সংরক্ষণ (`javascript:`/tracking URL চলবে)। Login lockout শুধু account-ভিত্তিক (অন্যের account lock করে DoS সম্ভব)।
কিছুটা ঢাকনা: server rate-limit-এর auth bucket (30/15 মিনিট/IP) login/recovery/register-কে ঢাকে — তবে identity route wired হলেই কেবল।
**বাকি কাজ:** token hash সংরক্ষণ + verify প্রবাহ; recovery-তে একটাই বৈধ token, reset-এ সব বাতিল, সমান response; avatar https allowlist; enumeration error এক করা।

### SEC-13 · খোলা — সংখ্যা হুবহু আগের
আবার গোনা: 66টি `.sql`, 224টি `CREATE TABLE`, মাত্র **69টিতে** `ENABLE ROW LEVEL SECURITY`, `FORCE` মাত্র **17টি statement (5 ফাইল)**, policy 69টি। `tenant_id` type মিশ্র: text 82 জায়গায়, uuid 15 জায়গায়। App table-owner role-এ connect করলে FORCE ছাড়া RLS bypass হয় — app role owner নয় এমন প্রমাণ/বাঁধন কোথাও নেই।
**বাকি কাজ:** সব tenant table-এ RLS+FORCE, app role non-owner, tenant_id type একরকম, অন্য tenant-এর row দেখা যায় না এমন policy test।

### SEC-14 · আংশিক — content scan আছে, কিন্তু সরু; symlink খোলা
Wave 8-এর "content scan নেই" দাবিটা পুরোপুরি ঠিক ছিল না: `tools/auto_push.py`-তে `SECRET_CONTENT` আছে — কিন্তু মাত্র 6 pattern (private-key block, `ghp_`, `github_pat_`, `AKIA`, `sk-`, `xox[baprs]-`)। Probe-এ generic `api_key = "..."`, DB connection string with password, JWT, `sk_live_...`, `password: ...` — কোনোটাই ধরা পড়েনি। Filename hint-এ `secrets.ts` ধরা পড়ে না (`secret.` substring নেই), `.example` দিয়ে শেষ হলেই name check ছাড়। Symlink reject/realpath যাচাই নেই — repo-র বাইরের ফাইলের symlink নিরীহ নামে উঠতে পারে (এখন repo-তে symlink 0টি)।
**বাকি কাজ:** pattern বাড়ানো (generic assignment, JWT, DB URL, provider key), symlink reject, `secrets.*` নাম ধরা।

### SEC-15 · আংশিক — server bucket আছে, ফাঁক রয়ে গেছে
বন্ধ অংশ: `rate-limit.js` — global 300/মিনিট/IP, auth bucket 30/15 মিনিট/IP (`POST /api/v1/auth/*` + `POST /api/v1/identity/accounts`), 429 + `Retry-After`, X-Forwarded-For শুধু `trustProxy`-তে, key map capped।
বাকি (probe-এ bucket যাচাই): SSO token/introspect, community invite, billing webhook, tenant/slug/domain claim — auth bucket-এ পড়ে না, শুধু global 300/মিনিট। Per-account সীমা নেই (IP বদলালে credential stuffing চলবে)। Counter process-memory-তে — একাধিক instance-এ সীমা গুণ হয়ে যাবে। RBAC denial audit প্রতিবার unbounded log-এ জমে (`store.auditLog.push`, cap/rotation নেই) — denial flood = storage DoS।
**বাকি কাজ:** endpoint অনুযায়ী bucket (SSO/webhook/invite/claim), per-account সীমা, shared store (scale-এর আগে), audit cap/rotation।

### SEC-16 · বন্ধ (service স্তরে)
`exam/service.js`: author view (answer key/rubric) এখন `actorId` + staff `actorRole` (author/teacher/marker/admin/ops) ছাড়া মেলে না, `listExams`-এও একই; শুধু `view:"author"` flag-এ হয় না। Test আছে।
বাকি: `actorRole` host-asserted (SEC-02); exam-এর route নেই। `createExam/publishExam/closeExam` author view ফেরত দেয় শুধু `by` থাকলেই — route বানানোর সময় staff যাচাই সেখানেও লাগবে। Student view-এ enrollment/status যাচাই service-এ নেই, সেটা route স্তরে নিশ্চিত করতে হবে।

### SEC-17 · খোলা — অপরিবর্তিত
Billing (`service.ts:135,144`), wallet (`service.ts:302,311`), files (`service.js:101,127`) — idempotency index এখনো `${tenantId}:${key}`। একই tenant-এর অন্য user একই key+payload দিলে অন্যের record replay পেতে পারে (payment intent/refund/topup/payout payload-এ accountId নেই), ভিন্ন payload-এ conflict oracle।
**বাকি কাজ:** key scope = tenant+actor+operation, replay-এর আগে ownership যাচাই।

---

## বাকি কাজের সাজানো তালিকা (অগ্রাধিকার ক্রমে)

1. **Auth ভিত্তি (SEC-02 + SEC-01):** একক `ActorContext` (session → membership → RBAC), সব permission এক catalog-এ (wallet/billing colon → dotted, learning null → public), অজানা code-এ registration fail, তারপর verifier+checker সহ module wiring ও browser-এ login/CSRF পুরো প্রবাহ প্রমাণ। এটা ছাড়া SEC-03/04/07/16-এর "বন্ধ" live হবে না।
2. **ক্ষমতার ফাঁক (SEC-05):** union-grant মেয়াদ নিয়ম + revoke rank/subset — দুটোই probe-প্রমাণিত bypass, wiring-এর আগেই বন্ধ করতে হবে।
3. **টাকার ফাঁক (SEC-17, SEC-03 wiring):** idempotency actor-scope; wallet step-up/destination populate করার আসল প্রবাহ।
4. **পরিচয় (SEC-12, SEC-10, SEC-15):** verification token সংরক্ষণ+verify, recovery এক-token+সমান response, avatar allowlist; SSO code revoke + state বাধ্যতামূলক + prompt=login; SSO/webhook/invite/claim rate bucket + per-account সীমা + audit cap।
5. **Tenant (SEC-11):** activate/suspend platform permission, maxMembers plan থেকে, invite-accept, তৈরির quota।
6. **তথ্য সুরক্ষা (SEC-13, SEC-09, SEC-08):** সব tenant table-এ RLS+FORCE + non-owner app role + policy test; DB TLS default verify-full; credential iss/aud/sub বাধ্যতামূলক + secret ≥32 + ttl cap।
7. **Push শৃঙ্খলা (SEC-14):** secret pattern বাড়ানো + symlink reject।

## যা যাচাই করা হয়নি (সৎ সীমা)

- কোনো module live চালিয়ে exploit প্রমাণ করা হয়নি (wired-ই নয়); probe গুলো service/router স্তরে চালানো, HTTP live প্রবাহ নয়।
- Test 168/168 চালানো হয়েছে snapshot-এর মাঝামাঝি (11:31 UTC নাগাদ); এরপর যোগ হওয়া wiring helper (rbac `syncTenantMembership` ইত্যাদি) এই test run-এ ছিল না, তবে সেগুলোর কোড পড়া হয়েছে।
- SQL migration চালিয়ে RLS আচরণ পরীক্ষা করা হয়নি (DB নেই); RLS মন্তব্য migration গুনে।
- P2/P3 (SEC-18…34) এই রিচেকের বাইরে — সেগুলো বন্ধ হয়েছে এমন দাবি এই ফাইল করে না।
- অডিট চলার সময় অন্য wave ফাইল বদলাচ্ছিল; snapshot-এর পরের বদল এই তালিকায় নেই — wiring শেষ হলে আরেকবার recheck দরকার।
