# Wave 8 — নিরাপত্তা অডিট ও ত্রুটির তালিকা (Security Audit & Defect List)

- **তারিখ / snapshot:** 2026-12-20, 11:25 UTC (17:25 Asia/Dhaka)। অডিট চলার সময় অন্য wave ফাইল যোগ করছিল (ফাইল 601 → 641), তাই line number পড়ার সময়ের; পরে সরতে পারে।
- **পরিধি:** `~/workspace/main-project` পুরোটা — `apps/api/src/modules/`-এর **39টি মডিউল**, `apps/api/src/server/`, `apps/web/`, `packages/db/`, `packages/design/`, `tools/auto_push.py`, SQL migration (66টি `.sql`)।
- **Snapshot count:** 641 ফাইল; কোড ফাইল (`.js/.ts/.mjs/.py`) 372টি, 57,578 line; route ফাইল আছে মাত্র **10/39 মডিউলে**।
- **পদ্ধতি:** grep pattern scan (secrets / injection / auth / crypto / CORS / CSRF / rate-limit) + সংবেদনশীল মডিউল হাতে পড়া (identity, sso, rbac, tenant, billing, wallet, payments, files, domains, audit, analytics, ai, automation, developer, miniapps, site-builder, community, server, db, web)। কোনো কোড বদলানো হয়নি; এই ফাইলটাই একমাত্র লেখা (`docs/security/`)।
- **রায়:** এখনো কোনো domain module server-এ wired নয়, auth stub (501) — তাই বেশিরভাগ ত্রুটি "live exploit" নয়, **wiring-এর আগেই ঠিক না করলে live হবে** এমন নকশা-ত্রুটি। টাকা/auth live করার আগে P0+P1 বন্ধ করা বাধ্যতামূলক। `docs/architecture/05-security.md`-এর দাবি (CSRF প্রতিটি লেখায়, MFA, rate-limit, secret vault) কোডে এখনো প্রমাণিত নয়।

## Grep scan-এর ফল (production কোড, test বাদে)

| Pattern | ফল |
|---|---|
| Hardcoded secret/password/api-key literal | **0** (শুধু test fixture-এ 11টি) |
| AWS/GitHub/OpenAI token, private-key block, DB connection string with password | **0** (JWT-আকৃতির 2টি শুধু test-এ) |
| `process.env.*SECRET/KEY/TOKEN` fallback default | **0** |
| `.env` / `.pem` / `.key` ফাইল repo-তে | **0** |
| `eval(` / `new Function` / `child_process` / `vm.runIn` / shell | **0** |
| SQL string concat / template-এ user মান | **0** (শুধু `quoteIdent()` দিয়ে identifier; মান `$n` placeholder) |
| `fetch(` (SSRF surface) | **0** production-এ |
| `innerHTML` | 1টি (`apps/web/src/main.js:17`), ভিতরে `escapeHtml` করা render |
| `Math.random` | শুধু retry jitter / SRS rng / test — token-এ নয় |
| MD5/SHA1 password hash | **0**; password = scrypt (identity), token = SHA-256 hash-at-rest |
| `timingSafeEqual` | 10টি ফাইলে (webhook, api-key, sso, files, payments…) |
| CORS `*` | **0**; allowlist exact-match |
| Cookie flag (`httpOnly`/`sameSite`) | শুধু comment-এ; আসল `Set-Cookie` কোড **নেই** |
| CSRF | শুধু comment/দাবি; enforcement কোড **নেই** |
| Rate-limit | কিছু মডিউলে ভিতরে আছে; server/login/token স্তরে **নেই** |

ভালো দিক, সত্যি করে বলা: secret hygiene, parameterized SQL-এর নকশা, PKCE S256 বাধ্যতামূলক, redirect URI exact-match, refresh rotation + reuse detection, webhook HMAC + amount exact-match, paid-gate entitlement-ভিত্তিক, file type allowlist + magic-byte — এগুলো ঠিক পথে আছে। নিচের ত্রুটিগুলো সেগুলোকে ঘিরে থাকা ফাঁক।

---

## P0 — wiring/live-এর আগে অবশ্যই বন্ধ

### SEC-01 · Server permission যাচাই করে না, শুধু "public কি না" দেখে
`apps/api/src/server/server.js:145` — `route.permission !== "public"` হলেই শুধু authenticated কিনা দেখে; permission string-এর মান (`platform.payout.decide`, `learning.certificate.issue`, `wallet:ops`…) কখনো যাচাই হয় না। Router (`router.js:56`) permission যেকোনো non-empty string নেয়, enum নেই — ভুল বানানও চলবে। আবার module permission গুলো RBAC catalog-এ (`rbac/catalog.js`, মাত্র `platform.*`/`tenant.*` 43টি) নেই, তাই RBAC দিয়ে যাচাই করলেও `unknown_permission` আসবে। **প্রভাব:** module wired হলেই যেকোনো logged-in user ops/admin endpoint-এ পৌঁছাবে, যদি module dispatcher নিজে না আটকায়। **ঠিক:** permission-এর একক catalog + server স্তরে RBAC check (tenant context সহ), অজানা permission-এ route registration fail।

### SEC-02 · Auth boundary অনির্ধারিত: 29/39 মডিউল actor/tenant/role ইনপুট হিসেবে বিশ্বাস করে
Route নেই: admission, ads, ai, analytics, attendance, audit, automation, booking, books, chat, courses, creator, developer, domains, exam, fees, files, freelance, institution, jobs, language, miniapps, notifications, payments, portfolio, reputation, search, shop, site-builder। এদের service `actorId`/`tenantId`/`isOps`/`isAdmin`/`isSystem` প্যারামিটার বিশ্বাস করে (creator/booking/files-এ স্পষ্ট)। অথচ server registry (`registry.js:168`) handler-কে শুধু `actorId` দেয় — support চায় `tenantId+actorRole`, sso চায় `authUserId`, billing/wallet/earning/community/learning চায় `req.actor{accountId,tenantId,permissions}`; **actor বানানোর কোড কোথাও নেই**। **প্রভাব:** wiring-এর সময় কেউ body/header থেকে এই মান বসালেই সম্পূর্ণ auth bypass / cross-tenant access। **ঠিক:** একটাই `ActorContext` তৈরির জায়গা (session → account → tenant membership → RBAC permissions), body থেকে actor/tenant/role কখনো নয়, প্রতিটি মডিউলের route-এ সেই context বাধ্যতামূলক।

### SEC-03 · Wallet payout-এর step-up ও destination verification client নিজেই দাবি করে
`wallet/routes.ts:220-221` — `destinationOwnershipVerified` ও `stepUpVerified` সরাসরি `req.body` থেকে boolean নেওয়া হয়; service (`wallet/service.ts:925-926`) শুধু boolean দেখে। **প্রভাব:** session চুরি/সাধারণ user নিজে `true` পাঠিয়ে যেকোনো destination-এ payout request করতে পারে; step-up-এর কোনো প্রমাণ নেই। **ঠিক:** দুটোই server-side প্রমাণ থেকে আসবে (সাম্প্রতিক password/passkey যাচাইয়ের timestamp, verified destination record-এর id), body থেকে কখনো নয়।

### SEC-04 · Session cookie কখনো set হয় না; CSRF সুরক্ষা নেই
Identity route `setSessionToken`/`clearSessionCookie` ফেরত দেয় (`identity/routes.ts:24,90`), কিন্তু server handler সেটা উপেক্ষা করে — কোনো `Set-Cookie` নেই, cookie flag (httpOnly/Secure/SameSite/host-bound) কোথাও বাস্তবায়িত নয়। Identity comment বলে "CSRF HTTP layer-এ", কিন্তু server-এ CSRF token/Origin check নেই। Billing webhook-এর `public:signature-verified` permission-ও server চেনে না (SEC-01-এর কারণে session চাইবে — webhook ভাঙবে; "public দিয়ে শুরু হলেই ছাড়" জাতীয় fix দিলে উল্টো ফাঁক খুলবে)। **ঠিক:** cookie set/clear + flag, লেখার কাজে CSRF (token বা strict SameSite + Origin যাচাই), webhook-এর জন্য আলাদা স্পষ্ট auth-mode enum।

### SEC-05 · RBAC: সাময়িক admin স্থায়ী admin বানাতে পারে
`rbac/service.js:273` — grant-এর `expiresAt` null (স্থায়ী) হলে granting assignment-এর মেয়াদ যাচাই-ই হয় না (`expiryMs == null ||` শর্ত)। আবার actor-এর permission একাধিক assignment মিলিয়ে গোনা হয়, কিন্তু মেয়াদ দেখা হয় শুধু একটা granting assignment-এর। **প্রভাব:** ১ দিনের delegatable admin সহযোগীকে স্থায়ী সমান ক্ষমতা দিয়ে যেতে পারে। এছাড়া `revokeRole`-এ subset যাচাই নেই — `rbac.revoke` থাকলেই অন্য holder থাকা অবস্থায় owner/super-admin revoke করা যায়। **ঠিক:** grant-এর মেয়াদ ≤ প্রতিটি permission-দাতা assignment-এর মেয়াদ; স্থায়ী grant শুধু স্থায়ী actor থেকে; revoke-এও rank/subset নিয়ম।

### SEC-06 · Billing trial client নিজে ঠিক করে — 365 দিন ফ্রি, বারবার
`billing/service.ts:563` — `trialDays` request থেকে আসে, সর্বোচ্চ 365, কোনো eligibility/payment-method/একবার-মাত্র নিয়ম নেই; নতুন subscription মানেই নতুন trial। **প্রভাব:** যেকোনো user নিজেকে বছরের পর বছর entitlement দিতে পারে, টাকা ছাড়াই। **ঠিক:** trial plan/price-এর server-side নীতি থেকে আসবে, account প্রতি একবার, payment method ছাড়া নয় (যদি নীতি তাই হয়)।

## P1 — গুরুতর

### SEC-07 · Files: tenant-visible ফাইল যেকোনো member মুছতে/দখল করতে পারে
`files/service.js` `#visible()` শুধু private ফাইলে owner দেখে; tenant-visibility ফাইলে `completeUpload`, `abortUpload`, `deleteFile` (282), signed-link issue — কোনোটিতেই owner/admin যাচাই নেই, `isAdmin` আবার caller-এর দেওয়া boolean। **প্রভাব:** একই tenant-এর যেকোনো member অন্যের ফাইল মুছে ফেলা/নিজের upload দিয়ে complete করা/link বানানো করতে পারে। **ঠিক:** লেখার কাজে owner-or-admin, `isAdmin` session/RBAC থেকে।

### SEC-08 · Reputation credential: খালি secret দিয়েও verify পাস করে
`reputation/privacy.js:42` — `verifyCredential` secret না থাকলে `""` দিয়ে HMAC করে; sign-এর দিকে minimum 16 থাকলেও verify-এর দিকে নেই। Payload-এ `exp` না থাকলে কখনো expire হয় না, `token.split(".")`-এর বাড়তি অংশ উপেক্ষিত, iss/aud/subject binding যাচাই নেই। **প্রভাব:** config-এ secret বাদ পড়লেই যে কেউ নিজের credential জাল করতে পারে। **ঠিক:** verify-তেও secret বাধ্যতামূলক (fail-closed), exp বাধ্যতামূলক, ঠিক 2 অংশ, audience/subject যাচাই।

### SEC-09 · DB TLS default বন্ধ; "require" মানেও certificate যাচাই নয়
`packages/db/src/config.js:42,90` — `sslMode` না দিলে `disable` (remote host হলেও plaintext, password সহ), `require` = `rejectUnauthorized:false` (MITM সম্ভব)। **ঠিক:** non-loopback host-এ default `verify-full`, `disable` শুধু loopback-এ স্পষ্টভাবে।

### SEC-10 · SSO: introspection oracle, চিরস্থায়ী consent, code বেঁচে থাকে
`sso/service.js` — (ক) যেকোনো confidential client অন্য client-এর token introspect করে `sub`/scope/client_id জানতে পারে; (খ) consent-এর মেয়াদ নেই, scope কমিয়ে আবার বাড়ালে পুরনো consent-এই auto-approve; (গ) `disableClient`/consent-revoke/scope-narrow authorization code revoke করে না (comment-এর দাবির উল্টো) — re-enable হলে 5 মিনিটের code আবার চলবে; (ঘ) `state` ঐচ্ছিক, `prompt=login` উপেক্ষিত (reauth হয় না), GET authorize-এ prior consent থাকলে code issue হয় (login CSRF-এর পথ)। **ঠিক:** introspect শুধু token-এর নিজের client/trusted resource server; consent expiry + scope বাড়লে নতুন consent; code-ও revoke; state বাধ্যতামূলক, prompt=login বাস্তবায়ন।

### SEC-11 · Tenant: review bypass ও suspension অকার্যকর
`tenant/service.ts` — `activate()` tenant-এর settings-permission ধারী (admin) নিজেই করতে পারে, comment-এ "ops decision" বললেও; `suspend`/`reactivate` শুধু owner-এর permission, তাই ops abusive tenant আটকাতে পারে না, owner নিজের suspension নিজেই তুলতে পারে। `maxMembers` client-এর দেওয়া, ঊর্ধ্বসীমা নেই (plan limit bypass)। `addMember` target-এর সম্মতি/invite ছাড়াই যেকোনো accountId যোগ করে। Tenant তৈরির quota নেই — slug squatting। **ঠিক:** activate/suspend platform permission-এ, maxMembers plan থেকে, invite-accept flow, তৈরির rate/quota।

### SEC-12 · Identity: verification token হারিয়ে যায়, recovery দুর্বল
`identity/service.ts:182` — verification token বানিয়ে mail পাঠানো হয় কিন্তু **কোথাও সংরক্ষণ হয় না**, verify endpoint-ও নেই; email কখনো verified হতে পারে না। Recovery: একসঙ্গে অনেক token বৈধ, পুরনো বাতিল হয় না, reset-এর পর বাকিগুলোও বাতিল হয় না, rate-limit নেই; mailer fail হলে existing account-এ `delivery:"failed"` আর অজানা email-এ `"queued"` — enumeration oracle। Login-এ IP rate-limit নেই, শুধু account lockout — অন্যের account ইচ্ছে করে lock করা যায় (DoS), credential stuffing আটকায় না। Register-এ duplicate email/phone/handle আলাদা error — enumeration। `avatarUrl` যাচাই ছাড়া সংরক্ষণ (javascript:/tracking URL)। **ঠিক:** token hash সংরক্ষণ + verify flow; recovery-তে একটাই বৈধ token, reset-এ সব বাতিল, সমান response; IP+account rate-limit; avatar https allowlist।

### SEC-13 · RLS আংশিক ও owner-bypass-যোগ্য
224টি table-এর মাত্র 69টিতে `ENABLE ROW LEVEL SECURITY`, `FORCE` মাত্র 17টি statement (5 ফাইল)। বাকি মডিউল (creator, site-builder, freelance, jobs, shop, portfolio, courses, books, attendance, admission, payments, booking, ads, sso, rbac…) RLS ছাড়া। App যদি table owner role-এ connect করে, FORCE ছাড়া RLS এমনিতেই bypass হয়। `tenant_id` কোথাও text, কোথাও uuid — `withTenant` যেকোনো string নেয়। **ঠিক:** সব tenant table-এ RLS+FORCE, app role owner নয়, tenant_id type একরকম, policy test (অন্য tenant-এর row দেখা যায় না — প্রমাণসহ)।

### SEC-14 · auto_push secret scan করে না, শুধু ফাইলের নাম দেখে
`tools/auto_push.py` — `SECRET_HINTS` শুধু filename-এ (`secret.` পর্যন্ত `secrets.ts`-কেও ধরে না), content scan নেই; `.js`-এ hardcoded key থাকলে সোজা push হবে। Symlink অনুসরণ করে repo-র বাইরের ফাইলও উঠতে পারে (নাম নিরীহ হলেই)। **ঠিক:** content-ভিত্তিক secret scan (এই অডিটের pattern গুলোই), symlink reject।

### SEC-15 · Rate-limit প্রায় কোথাও নেই (server স্তরে)
Login, recovery, SSO token/client-secret, community invite guess, backup-code, webhook, register, slug/domain claim — কোনোটিতেই IP/account rate-limit নেই server স্তরে। RBAC denial audit প্রতিবার log-এ জমে (unbounded) — denial flood = storage DoS। **ঠিক:** প্রান্তবিন্দু অনুযায়ী rate-limit + lockout নীতি, audit log-এ cap/rotation।

### SEC-16 · Exam answer-key view flag দিয়ে খোলে
`exam/service.js:66` — `getExam(tenantId, examId, {view:"author"})` কোনো actor যাচাই ছাড়াই answer key/rubric সহ view দেয়; studentId-ও ইনপুট। একই ধরনের view/role flag অন্য মডিউলেও আছে। **ঠিক:** view সিদ্ধান্ত session role থেকে, service স্তরেই actor যাচাই।

### SEC-17 · Idempotency key tenant-স্তরে, actor-স্তরে নয়
Billing/wallet/files-এ operation index `${tenantId}:${key}` — একই tenant-এর অন্য user একই key+payload দিলে অন্যের record replay পেতে পারে (কিছু payload-এ accountId নেই, যেমন payment intent/refund), ভিন্ন payload দিলে conflict oracle। **ঠিক:** key scope = tenant+actor+operation, replay-এর আগে ownership যাচাই।

## P2 — মাঝারি

### SEC-18 · Web preview server সব interface-এ, source tree পরিবেশন করে
`apps/web/server.mjs` — `listen(port)` host ছাড়া (LAN-এ খোলা), dist না থাকলে পুরো source tree, security header (CSP/nosniff/frame) নেই, symlink realpath যাচাই নেই, method সীমা নেই। Preview হলেও একই কোড production-এ গেলে তথ্য ফাঁস। **ঠিক:** `127.0.0.1` bind, শুধু dist, header, realpath যাচাই।

### SEC-19 · Public health/route তালিকা ভিতরের তথ্য ফাঁস করে
`GET /`, `/api/v1` (সব route+permission), `/health/modules` (module load error message, wired অবস্থা) — সব public। **ঠিক:** বাইরের জন্য শুধু liveness; বাকি authenticated/ops বা অন্তত load-error বিবরণ বাদ।

### SEC-20 · Registry সব module code import করে; registration আসলে atomic নয়
`registry.js` startup-এ প্রতিটি module import করে (side-effect চলবে), আর `registerModule`-এর comment atomic বললেও `router.add` মাঝপথে throw করলে আগের route গুলো mounted থেকে যায়। Handler module-এ একটাই permission সব method-এর জন্য (GET-ও, DELETE-ও)। **ঠিক:** import শুধু wired module-এর, আগে পুরো validation তারপর mount, method অনুযায়ী permission।

### SEC-21 · SSRF guard-এ ফাঁক; DNS rebinding অমীমাংসিত
`automation/webhook.js` `PRIVATE_HOST` — `localhost.` (trailing dot), IPv6 private/link-local (`fe80::`, `fd00::`, `::`), CGNAT `100.64/10` ধরে না; DNS rebinding deploy-time-এ ছেড়ে দেওয়া, transport-ই নেই। Automation schema-তে `url` type যেকোনো scheme (`file:`, `javascript:`) নেয়। Error message-এ পুরো URL echo হয় (credential সহ log-এ যেতে পারে)। **ঠিক:** IP range সম্পূর্ণ তালিকা + resolve করে যাচাই + redirect পুনঃযাচাই, url শুধু https।

### SEC-22 · ReDoS ও recursion DoS
User-দেওয়া regex সরাসরি `new RegExp` হয় automation schema (`schema.js:37,56`) ও ai eval-এ (`ai/eval.js:13`) — catastrophic pattern-এ CPU আটকে যাবে। Template/redact/block render recursion-এ গভীরতা সীমা সব জায়গায় নেই (JSON body 1MB-র ভিতরেও stack overflow সম্ভব)। **ঠিক:** pattern দৈর্ঘ্য/জটিলতা সীমা বা linear-time engine, সব recursion-এ depth cap।

### SEC-23 · Audit/analytics redaction compound key-তে ফাঁক
`audit/redaction.js` key মিল exact normalized — `passwordHash`, `webhookSecret`, `userEmail` ধরা পড়ে না; value pattern-এ opaque token/api-key/NID নেই। Hash chain unkeyed SHA-256 — DB লিখতে পারলেই পুরো chain আবার হিসাব করে জাল করা যায়, head hash যাচাই ঐচ্ছিক। Analytics-এও একই key ফাঁক (`contactEmail`), phone-আকৃতির value reject হয় না, subject id আসল accountId হলেও আটকায় না। **ঠিক:** key-তে substring/token মিল, chain-এ HMAC/signature + বাইরে head anchor, analytics-এ phone value-ও reject।

### SEC-24 · AI guardrail শুধু ইংরেজি regex; খরচের হিসাব ফাঁকি দেওয়া যায়
`ai/guardrails.js` injection pattern 5টি ইংরেজি বাক্যাংশ — বাংলা/অন্য ভাষা/encoding-এ সহজ bypass। PII redaction-এ নাম/NID/address/api-key নেই; provider output যাচাই হয় না (system prompt/PII ফাঁস আটকায় না)। `estTokens` client-এর — কম estimate দিয়ে reserve করে বেশি খরচ, settle cap-এ আটকে যায়। Timeout provider call abort করে না (খরচ চলতেই থাকে), prompt দৈর্ঘ্যের সীমা নেই, `system` caller-এর দেওয়া। **ঠিক:** ভাষা-নিরপেক্ষ নীতি + output filter, server-side token estimate, AbortSignal, দৈর্ঘ্য সীমা।

### SEC-25 · Community invite code plaintext, অনির্দিষ্ট মেয়াদ/ব্যবহার
`community/groups.ts:183,209` — code UUID-র প্রথম 16 hex (~60 bit) plaintext সংরক্ষিত, default `maxUses:null` (অসীম), ttl ঊর্ধ্বসীমা নেই, guess-এ rate-limit নেই। **ঠিক:** hash সংরক্ষণ, default সীমিত uses/মেয়াদ, rate-limit।

### SEC-26 · Webhook/API-key secret শক্তির নিয়ম অসামঞ্জস্য
Payments webhook secret minimum মাত্র 8 অক্ষর (`payments/service.js:71`); bare-hex signature-এ timestamp নেই — ধরা পড়লে চিরকাল replay (event dedupe আংশিক রক্ষা)। Developer webhook খালি secret নেয়, automation যেকোনো ছোট secret। Developer API key-এর prefix-এ secret-এর 8 অক্ষর থাকে, scope-এ `"*"` wildcard দেওয়া যায় যাচাই ছাড়া। **ঠিক:** সব জায়গায় ≥32 অক্ষর/256-bit, timestamp বাধ্যতামূলক, wildcard scope শুধু ops।

### SEC-27 · Render-এ href scheme পুনঃযাচাই নেই (site-builder), sandbox ফাঁক
`site-builder/render.js` escape করে কিন্তু `ctaUrl`/`src`-এর scheme render-এ আবার দেখে না — validation bypass/import হলে `javascript:` href XSS। Miniapps/developer: `runWithTimeout` আসল কাজ থামায় না (CPU loop চলতেই থাকে), `WindowQuota` Map অসীম বাড়ে, bridge-এ grantedScopes array বাইরে থেকে বদলানো যায়, storage namespace শুধু slug (tenant+user নয় — collision)। Miniapp CSP-তে entryUrl https কিনা sandbox নিজে দেখে না। **ঠিক:** render-এ scheme allowlist, worker/process isolation, quota cleanup, scope copy+freeze, namespace-এ tenant+user।

### SEC-28 · Error বিবরণ ফাঁস
Server `toHttpError` যেকোনো thrown object-এর status/code/message/details বিশ্বাস করে client-কে পাঠায়। DB error-এ SQL-এর প্রথম line + pg message, billing webhook mismatch-এ expected amount, domains `checkSlug` অন্য tenant-এর id/status/তারিখ ফাঁস করে, SSO-তে unknown/disabled/bad-secret আলাদা error (client enumeration)। **ঠিক:** client-এর জন্য সাধারণ error, বিবরণ শুধু server log-এ (secret ছাড়া)।

### SEC-29 · টাকার global lock-এর ভিতরে gateway call — DoS
Billing/wallet `withLock` পুরো service জুড়ে একটাই lock, তার ভিতরে gateway/ledger `await` — ধীর gateway মানেই সব টাকার কাজ আটকে। **ঠিক:** lock শুধু state বদলের অংশে, বাইরের call lock-এর বাইরে idempotency দিয়ে।

### SEC-30 · Password/backup/MFA নীতি architecture-এর চেয়ে পিছিয়ে
scrypt N=16384 (বর্তমান OWASP সুপারিশের নিচে), backup code 8 অক্ষর (~40 bit, modulo bias), backup-code/issue-তে rate-limit/lockout নেই, MFA/passkey কোথাও নেই অথচ architecture-এ admin MFA বাধ্যতামূলক বলা। Session-এ idle timeout/rotation নেই, config default যাচাই ছাড়া বদলানো যায়। **ঠিক:** scrypt parameter বাড়ানো (hash format-এ version আছে, সম্ভব), backup code লম্বা + rate-limit, admin MFA বাস্তবায়ন বা architecture সংশোধন।

## P3 — নিম্ন / hardening

### SEC-31 · Hash lookup-এ `===` তুলনা
Identity backup code, courses certificate, community invite — hash/code `find(... === ...)` দিয়ে খোঁজা হয়। High-entropy বলে ঝুঁকি কম, তবু ধারাবাহিকতার জন্য constant-time/index lookup ভালো।

### SEC-32 · Header hardening অসম্পূর্ণ
API-তে nosniff/frame/referrer/no-store আছে, কিন্তু CSP/HSTS/Permissions-Policy নেই (proxy-তে থাকলে লিখে রাখতে হবে); web shell-এ কোনো header-ই নেই, `index.html`-এ CSP meta নেই। Signed file link token URL query-তে যায় (log/history/referrer-এ থাকে) — স্বল্প মেয়াদ + maxDownloads default বাধ্যতামূলক করা ভালো।

### SEC-33 · Dependency ও CI শৃঙ্খলা নেই
Runtime dependency শূন্য — ভালো। কিন্তু `pg` driver package.json-এ ঘোষিত নয়, lazy import, version pin/lockfile নেই; repo-তে CI/SAST/secret-scan নেই (`.github` নেই)। **ঠিক:** pg ঘোষণা+pin, lockfile, CI-তে এই অডিটের grep pattern গুলো gate হিসেবে।

### SEC-34 · Test fixture-এ secret-আকৃতির মান
Test-এ hardcoded secret/password/JWT উদাহরণ আছে (11+2টি)। আসল secret নয় বলেই মনে হয়, তবু production config-এ একই মান reuse হলে বিপদ — fixture-এ স্পষ্ট `test-only` চিহ্ন ও production-এ দুর্বল secret reject (SEC-26) দরকার।

---

## অগ্রাধিকার ক্রম (সাজানো কাজের তালিকা)

1. **Auth ভিত্তি:** SEC-01, SEC-02, SEC-04 — একক ActorContext + permission catalog + cookie/CSRF। এটা ছাড়া কোনো module wire করা যাবে না।
2. **টাকার ফাঁক:** SEC-03, SEC-06, SEC-17, SEC-29।
3. **ক্ষমতার ফাঁক:** SEC-05, SEC-07, SEC-11, SEC-16।
4. **পরিচয়:** SEC-12, SEC-10, SEC-15, SEC-30।
5. **তথ্য সুরক্ষা:** SEC-13, SEC-09, SEC-23, SEC-08।
6. **বাকি:** SEC-14, SEC-18–SEC-22, SEC-24–SEC-28, SEC-31–SEC-34।

## যা যাচাই করা হয়নি (সৎ সীমা)

- কোনো module live চালিয়ে exploit প্রমাণ করা হয়নি (wired-ই নয়); ফলাফল code পড়া + grep ভিত্তিক।
- Docs-এর বড় volume (developer-docs/master-plan) secret scan-এর বাইরে রাখা হয়েছে আকারের কারণে; code+config scan সম্পূর্ণ।
- SQL migration চালিয়ে RLS আচরণ পরীক্ষা করা হয়নি (DB নেই); RLS মন্তব্য migration পড়ে।
- অডিট চলার সময় যোগ হওয়া নতুন ফাইল snapshot-এর পরের হলে এই তালিকায় নেই — wiring-এর আগে আরেকবার scan দরকার।
