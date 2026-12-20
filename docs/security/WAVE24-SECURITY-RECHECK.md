# Wave 24 — Security recheck: SEC-35 বন্ধ কিনা + SEC-12/13/15 হালনাগাদ

- **Snapshot:** 2026-12-20 16:01–16:09 UTC, Node v24.22.1,
  `~/workspace/main-project` only। এই recheck শুধু এই file আর
  `docs/qa/WAVE24-QA-REPORT-2026-12-20.md` লিখেছে; code বদলায়নি,
  push করেনি। কোনো secret value কোথাও ছাপা হয়নি।
- **পদ্ধতি:** Wave 23 দাবি claim ধরে নিজে probe — full root suite শেষ
  run-এ **1785/1785** (167 s; প্রথম run-এ concurrent Wave 24 edit-এর
  কারণে 1722/1734, 12 fail — QA report-এ নোট করা), typecheck exit 0,
  syntax 612/612, OpenAPI 997 operation drift নেই, secret scan
  1054 file / 0 findings; default wiring-এ live HTTP probe (test double
  নেই, host hook শুধু ops bootstrap-এ, Wave 23 test-এর মতোই) MFA
  challenge-এর সব আক্রমণ-আকারে: password-only, token-কে session cookie
  বানানো, supersede, exhaustion, reuse, expiry, step-up, reissue,
  kill-switch freeze। আসল PostgreSQL/mail/payment/IdP চলেনি — এই
  workspace-এ সেগুলো নেই (`psql`/`postgres`/`docker` binary নেই)।
- **Verdict: SEC-35 ✅ বন্ধ (live probe-প্রমাণিত)। SEC-12/13/15 তিনটাই
  ⚠️ partial — আগের চেয়ে এগিয়েছে, কিন্তু default off / আসল external
  system-এ অপ্রমাণিত। নতুন defect ১টি: SEC-36 (low)।**

| ID | অবস্থা | এক লাইনে |
|---|---|---|
| SEC-35 MFA enforce | ✅ closed (live) | Password-only login-এ challenge, কোনো session cookie নেই; reuse/expiry/exhaustion/supersede সব 401; step-up ও backup reissue-এ factor বাধ্যতামূলক |
| SEC-12 identity/mail | ⚠️ partial | Mail-proof harness আছে, env ছাড়া নিজেই PENDING/exit 2; default `MAIL_PROVIDER=none`, register `not_configured`, আসল mailbox proof নেই |
| SEC-13 RLS/roles | ⚠️ partial, এগিয়েছে | Boot platform migration opt-in + runtime roles (`SET LOCAL ROLE`, pilot 3/39 module main_app path) code-এ; default off, আসল PG-তে apply/denial proof নেই |
| SEC-15 rate-limit | ⚠️ partial, এগিয়েছে | DB mode-এ shared PG store auto-wire, table/privilege না থাকলে boot abort (fail-closed); RBAC audit cap 10,000 হয়েছে। আসল PG/multi-instance proof নেই |
| **SEC-36 terms placeholder** | 🆕 **open, low** | Terms registry wired, কিন্তু কার্যকর একমাত্র version placeholder v1 (`contentRef:null`) — user এমন terms-এ সম্মতি record করছে যার text-ই নেই |

## SEC-35 — বন্ধ (live probe, default wiring)

Probe ধারাবাহিকতা: register → login (MFA নেই: 200, session cookie) →
TOTP enroll 201 → confirm 200 `enabled:true` → backup codes 10টি
(password+TOTP) → logout। তারপর চুরি-যাওয়া-password দৃশ্য:

- **Password-only login:** 200 কিন্তু `mfaRequired:true`,
  `methods:["totp","backup_code"]`, challenge মেয়াদ 5 মিনিট,
  response-এ `accountId` নেই, **Set-Cookie একটাও নেই** — session
  cookie তো নয়ই। Challenge অবস্থায় `GET /identity/profile` **401**;
  challenge token-কে `__Host-session` cookie হিসেবে বসিয়ে profile
  চাইলেও **401** — token অন্য কিছু authenticate করে না।
- **Supersede:** দ্বিতীয় password login প্রথম challenge-কে মেরে ফেলে;
  প্রথম token + সঠিক backup code → **401 AUTH_INVALID**, session নেই।
  দ্বিতীয় challenge + backup code → 200, তখনই session cookie।
- **Exhaustion:** এক challenge-এ 5 বার ভুল backup code (প্রতিবার 401)
  → তারপর সঠিক code দিলেও **401 AUTH_INVALID**, session নেই। Cap
  `mfaChallengeMaxAttempts: 5` (`identity/types.ts:770`) কার্যকর।
- **Reuse:** সফল completion-এর পর একই challenge token আবার সঠিক
  backup code সহ → **401 AUTH_INVALID**। Single-use সত্যি।
- **Expiry:** injected clock 6 মিনিট এগিয়ে (TTL 5 মিনিট) completion
  → **401 AUTH_INVALID**। ব্যর্থ expiry চেষ্টায় backup code খরচ হয়নি:
  নতুন challenge-এ একই code → 200। সঠিক ক্রম (আগে challenge validity,
  পরে factor)।
- **Step-up:** password-only → **401 MFA_REQUIRED**; backup code →
  200 `{method:"backup_code"}`। SEC-03 payout gate এখন আর শুধু
  password-এ খোলে না।
- **Backup reissue:** password-only → **401 MFA_REQUIRED** (enroll-এর
  পরপরই এবং পরেও); password+TOTP → 201 (10 code);
  password+backup code → 201 (10 code)। মালিকের code set আর নীরবে
  invalidate করা যায় না।
- **Kill-switch freeze-এ login:** ops `registration` freeze করলে নতুন
  register 503 MODULE_DISABLED, কিন্তু MFA user-এর দুই ধাপের login
  (challenge 200 → factor 200 → profile 200) পুরো চলে — freeze
  বিদ্যমান user-কে আটকায় না, design অনুযায়ীই।
- MFA ছাড়া user-এর login আগের মতোই সরাসরি session — regression নেই।

Wave 22-এর SEC-35 আক্রমণ (password alone → login 200 session,
step-up 200, reissue 201) তিনটাই এখন বন্ধ। **SEC-35 closed।**
Residual (defect নয়): MFA disable-এ factor লাগা Wave 22 থেকেই ছিল;
passkeys/WebAuthn এখনো নেই; `MFA_ENCRYPTION_KEY` না দিলে ephemeral
per-process key — durable PG থাকলে restart-এ enrollment undecryptable
হবে, ops-কে set করতেই হবে।

## SEC-12 — partial (harness এসেছে, proof আসেনি)

- `node tools/mail-proof.mjs` env ছাড়া: **exit 2, state PENDING**,
  `sent:0, accepted:0` — নিজেই বলে live proof বাকি, success সাজায় না।
  Harness ঠিকঠাক সৎ।
- Default (`MAIL_PROVIDER=none`): register 202
  `verificationDelivery:"not_configured"` — আগের মতোই। Verification/
  recovery mail পৌঁছানোর কোনো পথ default-এ নেই।
- বাকি: আসল provider configure করে harness-এ provider acceptance +
  inbox-এ পৌঁছানো, তারপর register→mailbox→verify→login। Partial থাকে।

## SEC-13 — partial, এগিয়েছে (opt-in wiring; proof নেই)

Wave 22-এর তিন আপত্তির হালনাগাদ:

1. **Apply path এসেছে, opt-in:** `DATABASE_APPLY_PLATFORM_MIGRATION=1`
   দিলে boot-এ platform scope (roles/grants সহ) apply হয়
   (`postgres-boot.js:101`, `.env.example:71-76`); off থাকলে boot
   log-এ স্পষ্ট লেখা থাকে apply হয়নি, ready-তে databaseRoles failing।
2. **Runtime role selection এসেছে, opt-in + pilot:**
   `DATABASE_RUNTIME_ROLES=on` দিলে `main_app`/`main_service` probe
   করে wiring `SET LOCAL ROLE main_service`-এর নিচে চলে, tenant path
   `pg.withAppTenant` দিয়ে `main_app` + `app.tenant_id`
   (`postgres-wiring.js:61-77,814-823`)। কিন্তু **pilot মাত্র 3/39
   module** app path-এ; বাকি 36 module service path-এ, অর্থাৎ তাদের
   tenant query-তে RLS এখনো বাধা নয় — code নিজেই সেটা লিখে রেখেছে
   (`postgres-wiring.js:77`)।
3. **আসল PG proof এখনো নেই:** এই workspace-এ PostgreSQL binary/docker
   নেই; apply/rollback আর `main_app` হিসেবে cross-tenant denial কখনো
   চলেনি (test recording fake দিয়ে, সৎভাবে label করা)।

Default boot-এ (কোনো env নেই) অবস্থা Wave 22-এর মতোই in-memory,
ready 503 — fail-closed, কিন্তু RLS দাবি করা যাবে না। Partial থাকে।

## SEC-15 — partial, এগিয়েছে (shared store wired; proof নেই)

- DB mode-এ shared rate-limit store এখন auto-wire হয়
  (`postgres-wiring.js:754-791`): `rate_limit_buckets` table না থাকলে
  বা SELECT/INSERT/UPDATE privilege না থাকলে **boot abort** করে
  migration-এর নাম বলে — per-process counter-এ নীরব fallback নেই।
  Per-hit ব্যর্থতায় request-time 503 fail-closed (Wave 22-তে probe করা)।
  তবে table-টা আসে platform migration থেকে, যেটা opt-in (SEC-13) —
  অর্থাৎ DB mode + platform migration off = boot-ই হবে না, সেটা সৎ
  কিন্তু ops-কে জানতে হবে।
- **RBAC audit log cap হয়েছে:** `auditLogMaxEntries` default 10,000
  (`rbac/service.js:27`), overflow trim + মোট emitted count থাকে।
  Wave 22-এর uncapped `push` আপত্তি বন্ধ।
- বাকি: আসল PG-তে multi-instance counter proof (দুই instance মিলিয়ে
  limit একবারই গোনে) কখনো চলেনি। Partial থাকে।

## SEC-36 — নতুন, open, low: কার্যকর terms এখনো placeholder

Terms registry Wave 23-এ wired এবং endpoint live: anon
`GET /api/v1/identity/terms` 200 `{version:"v1", placeholder:true,
contentRef:null, acceptedVersions:["v1"]}`; register-এ ভুল version
400; `/identity/terms/me`-তে acceptance record দেখা যায়। কিন্তু
কার্যকর একমাত্র version-টাই placeholder — কোনো আসল terms text নেই,
`contentRef` null। অর্থাৎ প্রতিটি registration-এ user এমন শর্তে
সম্মতির record তৈরি হচ্ছে যার বিষয়বস্তুই প্রকাশিত হয়নি; পরে আসল
terms এলে এই acceptance-গুলো আইনত/নৈতিকভাবে দুর্বল। System নিজে
`placeholder:true` বলে সৎ, তাই severity low — কিন্তু আসল user নেওয়ার
আগে আসল terms publish করে v1 retire করতে হবে, আর placeholder-এ
সম্মতি দেওয়া account-গুলোকে নতুন version আবার accept করাতে হবে।

আর কোনো নতুন bypass পাওয়া যায়নি এই probe-এ: challenge token session
হিসেবে চলে না, supersede/exhaustion/reuse/expiry সব fail-closed,
freeze login আটকায় না কিন্তু registration সত্যিই আটকায়।

## বাকি কাজ (priority অনুযায়ী)

1. **আসল PostgreSQL proof** (SEC-13/15 + QA P0 একসাথে): platform
   migration opt-in on করে apply, `main_app` cross-tenant denial,
   runtime roles pilot 3/39 থেকে সব module, shared rate-limit
   multi-instance গোনা, register→restart→login survival, rollback।
2. **SEC-12:** আসল mail provider + mail-proof harness দিয়ে acceptance
   ও inbox delivery, register→verify→login।
3. **SEC-36:** আসল terms text publish, placeholder v1 retire,
   re-acceptance flow।
4. Deployment: `MFA_ENCRYPTION_KEY` + durable audit chain key set করা;
   pushed tree-তে CI `security` job green-এর প্রমাণ (এই 0-commit
   checkout থেকে অসম্ভব)।

## যা যাচাই হয়নি (সৎ সীমা)

- আসল PostgreSQL/mail/payment/AI/IdP চলেনি; probe local HTTP + code
  read + full suite।
- SEC-01/02/04–11/14/16–34 এই wave-এ আবার probe হয়নি; আগের verdict
  থাকে, suite (1785/1785) তার বিরোধিতা করে না।
- 16:09 UTC snapshot-এর পর যা land করেছে (tree তখনো বদলাচ্ছিল)।
