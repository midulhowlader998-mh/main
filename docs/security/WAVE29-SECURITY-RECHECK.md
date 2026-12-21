# Wave 29 — Security recheck: SEC-37 blind invite + SEC-12/13/15/36

- **Snapshot:** 2026-12-20 17:45–18:00 UTC, Node v24.22.1,
  `~/workspace/main-project` only। এই recheck শুধু এই file আর
  `docs/qa/WAVE29-QA-REPORT-2026-12-20.md` লিখেছে; code বদলায়নি,
  push করেনি। কোনো secret value কোথাও ছাপা হয়নি।
- **পদ্ধতি:** Wave 28 দাবি (SEC-37 blind invite row fix, gate
  1884/1884, app-path 14/39, OpenAPI 362 documented) claim ধরে নিজে
  probe — full root suite শেষ run-এ **1960/1960** (প্রথম run
  1927/1930, 3 fail, concurrent Wave 29 edit; QA report-এ নোট করা),
  typecheck exit 0, syntax 676/676, OpenAPI 1005 operation (478
  documented) drift নেই, secret scan 1138 file / 0 findings; default
  wiring-এ live HTTP probe (rate-limit on; host hook শুধু invitee
  verified করা আর ops bootstrap) invite oracle-এর সব আকারে —
  list, decline, revoke, blind accept/decline, quota (service-level),
  actor-side ব্যর্থতা, ops summary gate, restart। আসল
  PostgreSQL/mail/payment/IdP চলেনি — এই workspace-এ সেগুলো নেই
  (`psql`/`postgres`/`docker` binary নেই)।
- **Verdict: SEC-37 ✅ closed (deterministic list oracle বন্ধ, live
  প্রমাণিত)। নতুন defect SEC-38+ পাওয়া যায়নি এই probe-এ।
  SEC-36 ⚠️ partial (admin publish route live, কার্যকর terms এখনো
  placeholder)। SEC-12/13/15 তিনটাই ⚠️ partial — SEC-13 app-path
  snapshot-এ 16/39 (Wave 28 দাবি 14/39); তবু default off / আসল
  external system-এ অপ্রমাণিত।**

| ID | অবস্থা | এক লাইনে |
|---|---|---|
| **SEC-37 invite list oracle** | ✅ **closed** | চার ক্ষেত্রেই owner list-এ ঠিক 1টি anonymized entry, `accountId`/blind flag নেই; decline-এ entry থাকে, revoke/quota uniform, blind row accept/decline 404 |
| SEC-12 identity/mail | ⚠️ partial | Mail-proof PENDING/exit 2, register `not_configured`; email-invite-এর verified শর্ত পূরণের mail পথই default-এ নেই |
| SEC-13 RLS/roles | ⚠️ partial, এগিয়েছে | App-path snapshot-এ 16/39 module (Wave 28 দাবি 14/39); platform migration + runtime roles opt-in/default off; আসল PG apply/denial proof নেই |
| SEC-15 rate-limit | ⚠️ partial | Invite bucket 30/15 min/IP code-এ আছে (`rate-limit.js:67,216`); shared PG store wired কিন্তু আসল PG/multi-instance proof নেই; per-account invite সীমা এখনো নেই |
| SEC-36 terms placeholder | ⚠️ partial | Admin register/effective route + hash pin + re-consent + readiness gate (Wave 27 probe); কার্যকর version এখনো placeholder v1, আসল text publish হয়নি |
| SEC-38+ নতুন | — | এই probe-এ নতুন defect মেলেনি (নিচে যা যা পরীক্ষা হয়েছে) |

## SEC-37 — closed (live probe প্রমাণ)

Wave 27-এর defect ছিল: 202 uniform হলেও owner-এর
`GET /tenants/:id/invites` list-এ verified target-এর আসল invite +
`accountId` দেখা যেত, ghost/unverified/member-এ list খালি থাকত।
Wave 28 fix: প্রতিটি actor-valid identifier attempt-এ ঠিক একটি
identifier-addressed row থাকে — deliverable হলে সেটাই আসল invite,
নইলে blind row (sentinel account id, notify হয় না, accept করা যায়
না); owner-এর list-এ দুটোই anonymized (`inviteView`,
`tenant/service.ts:491` — `accountId` ও blind flag দুটোই আটকানো)।

নিজের probe (fresh tenant, একটা করে identifier):

| Probe identifier | Invite response | Owner-এর list |
|---|---|---|
| verified email | 202 `{inviteSent:true}`, 79 byte, Set-Cookie 0 | **1টি entry, accountId নেই** |
| ghost email | 202, 79 byte, Set-Cookie 0 | **1টি entry, accountId নেই** |
| unverified email | 202, 79 byte, Set-Cookie 0 | **1টি entry, accountId নেই** |
| already-member (owner) email | 202, 79 byte, Set-Cookie 0 | **1টি entry, accountId নেই** |

চার entry-র key set হুবহু এক (`id, tenantId, source, identifier,
role, status, expiresAt, createdAt`); identifier শুধু inviter-এর
নিজের টাইপ করা ঠিকানা। ভেতরে শুধু verified ক্ষেত্রে deliver হয়েছে
(invitee my-invites 1টি; unverified/owner খালি; anon 401)।

পার্শ্ব-পথগুলোও uniform কিনা পরীক্ষা হয়েছে:

- **Decline:** verified invitee decline (200) করার পর owner list
  **byte-identical** (একই id/shape) — entry অদৃশ্য হয়ে অস্তিত্ব
  প্রমাণ করে না; my-invites খালি। একই identifier re-invite করলে
  আবার deliver হয়, list তবু 1টি entry।
- **Revoke:** ghost entry ও verified entry দুটোই owner revoke করতে
  পারে (200 `{revoked:true}`), list খালি হয়; verified revoke-এ
  invitee-র my-invites-ও খালি।
- **Blind row:** id জানা থাকলেও accept/decline দুটোই **404
  INVITE_NOT_FOUND** (owner ও verified তৃতীয় পক্ষ দুজনের ক্ষেত্রেই)।
- **Quota:** service-level cap 2 (owner + 1 slot)-এ verified ও ghost
  দুই ক্ষেত্রেই পরের account invite **QUOTA_EXCEEDED** — blind row
  slot ধরে, quota উত্তর দিয়ে oracle হয় না।
- **Actor-side:** ভুল role 400, outsider invite 403, anon 401,
  outsider list 404 — সব target-নিরপেক্ষ। `!!!` identifier handle
  হিসেবে blind row হয়ে 202 — uniform।
- Suite-এর `invite-sec37.test.ts` (9 test) cross-address
  (email বনাম handle, identifier বনাম account), at-cap, pre-fix
  legacy row anonymization, migration 0005 shape — সব সবুজ
  (1960/1960 run-এর অংশ)।

সৎ সীমা (code নিজেই `service.ts:720`-এ বলে): **timing channel বন্ধ
হয়নি** — deliverable পথে resolver/membership/quota/notification-এর
বাড়তি কাজ হয়, blind পথে হয় না। Wave 27-এর in-memory মাপে signal
মেলেনি, কিন্তু আসল PostgreSQL-এ বাড়তি query/write মাপা যেতেও
পারে। Deterministic oracle বন্ধ; statistical timing PG proof-এর
সঙ্গে আবার মাপতে হবে। Invite bucket (30/15 min/IP) probing-এর গতি
সীমিত রাখে।

## Ops summary gate (SEC-19) — ঠিকঠাক (live probe)

- Anon ও সাধারণ member: `/health/ready`-তে শুধু per-check `{ok}`
  flag; `/health/modules` summary শুধু counts (discovered 39, loaded
  39, wired 39, wiredRoutes 1005 সংখ্যা হিসেবে), module entry-তে
  name/status/wired/routes/loadError-code মাত্র — permission তালিকা,
  wired নামের তালিকা, error message নেই।
- Super-admin (ops): একই route-এ full detail — dotted permission
  তালিকা, wired module নামের তালিকা, entry/language/migrations সহ
  module detail।
- Member-কে ops detail দেওয়া হয় না; presented-but-unverifiable
  credential-ও minimal shape পায় (code: `health.js` SEC-19)।
  কোনো bypass মেলেনি এই probe-এ।

## SEC-36 — partial (route তৈরি, text বাকি; অপরিবর্তিত)

Admin register/effective route, hash pin, re-consent, readiness gate
Wave 27-এ live প্রমাণিত। এই snapshot-এও default boot-এ placeholder
v1 effective, register-এ `consentKind:"placeholder-consent"` সৎভাবে
বলা হয়, ready-তে `terms:{ok:false}`। বাকি শুধু আসল terms text
publish করে v1 retire করা — code-এর ঘাটতি নয়, operator সিদ্ধান্ত।
আসল user নেওয়ার আগে publish + re-consent বাধ্যতামূলক।

## SEC-12 — partial (অপরিবর্তিত)

- `node tools/mail-proof.mjs` env ছাড়া: **exit 2, PENDING,
  sent 0, accepted 0** — সৎ, success সাজায় না।
- Default register: `verificationDelivery:"not_configured"`।
- Email-invite শুধু verified account-এ পৌঁছায় (squatting ঠেকাতে ঠিক
  সিদ্ধান্ত), অথচ verify করার mail পাঠানোর পথই default-এ নেই —
  mail provider না এলে email-invite কার্যত মৃত, handle-invite-ই
  একমাত্র পথ (তাও active account লাগে)।
- বাকি: আসল provider + harness দিয়ে acceptance/inbox delivery,
  তারপর register→verify→login→email-invite পুরো পথ।

## SEC-13 — partial, এগিয়েছে (16/39 snapshot; proof নেই)

- App-path (`main_app` + `app.tenant_id`) code-এ গুনে snapshot-এ
  **16/39 module** (admission, analytics, attendance, audit,
  automation, chat, domains, exam, files, institution, language,
  learning, miniapps, notifications, search, support;
  `postgres-wiring.js` POSTGRES_APP_PATH_MODULES) — Wave 28 দাবি
  14/39, Wave 27-এ 9/39 ছিল। বাকি 23 service path-এ, counted কারণ
  code-এ লেখা (global-registry, snapshot-hydrate, money-deferred
  billing/wallet)।
- তবু: `DATABASE_APPLY_PLATFORM_MIGRATION` ও
  `DATABASE_RUNTIME_ROLES` দুটোই opt-in, default off; default boot
  in-memory, ready 503 (`persistence:{ok:false}`), restart-এ login
  401 — fail-closed, কিন্তু RLS দাবি করা যাবে না।
- আসল PG proof এখনো নেই: apply/rollback, `main_app` cross-tenant
  denial, restart-survival কখনো চলেনি (workspace-এ PG binary নেই;
  test recording fake দিয়ে, সৎভাবে label করা)। Blind invite row-এর
  migration 0005-ও আসল PG-তে apply হয়নি — shape test মাত্র।

## SEC-15 — partial (bucket আছে; proof নেই)

- Invite bucket: `POST /tenants/:id/members(/invite)` strict bucket
  **30/15 min/IP** (`rate-limit.js:67,216-217`; Wave 27-এ live
  মাপা 30×202 → 429, code অপরিবর্তিত)। My-invites GET strict
  bucket-এ নেই — নিজের list পড়া বলে ঠিক আছে।
- DB mode-এ shared PG store auto-wire + table/privilege না থাকলে
  boot abort (আগে যাচাই করা); RBAC audit cap আছে।
- বাকি: আসল PG-তে multi-instance counter proof। Invite bucket
  per-IP বলে IP ঘোরালে probing/notify-spam-এর গতি বাড়ে;
  per-account/per-target invite সীমা এখনো নেই — SEC-37 বন্ধ হলেও
  এই সীমাটা যোগ করা উচিত (নতুন defect নয়, SEC-15-এরই বাকি অংশ)।

## SEC-38+ — নতুন defect খোঁজা হয়েছে, মেলেনি

এই probe-এ যা যা পরীক্ষা হয়েছে: চার-ক্ষেত্র list oracle, decline
অদৃশ্য-হওয়া, revoke অসমতা, blind accept/decline, quota উত্তর,
actor-side error অসমতা, malformed identifier, outsider list/invite,
anon my-invites, ops summary gate (anon/member/ops), restart
data-loss, secret scan (1138 file, 0 findings)। কোনোটাতেই নতুন
defect মেলেনি। জানা বাকি ঝুঁকি আগের ID-তেই আছে: timing channel
(SEC-37-এর সৎ সীমা), per-account invite সীমা (SEC-15), mail
(SEC-12), RLS proof (SEC-13), terms text (SEC-36)।

## বাকি কাজ (priority অনুযায়ী)

1. **আসল PostgreSQL proof** (SEC-13/15 + QA P0): platform migration
   apply (blind invite 0005 সহ), `main_app` denial, app-path 16/39
   থেকে বাড়ানো (money pair সহ), shared rate-limit multi-instance,
   restart-survival, rollback; সেই সঙ্গে invite timing PG-তে মাপা।
2. **SEC-12:** আসল mail provider + acceptance/inbox proof,
   register→verify→login→email-invite।
3. **SEC-36:** আসল terms text publish, v1 retire, re-consent।
4. **SEC-15:** per-account/per-target invite সীমা যোগ করা।
5. Deployment: durable audit/MFA key; pushed tree-তে CI `security`
   job green-এর প্রমাণ (0-commit checkout থেকে অসম্ভব)।

## যা যাচাই হয়নি (সৎ সীমা)

- আসল PostgreSQL/mail/payment/AI/IdP চলেনি; probe local HTTP +
  code read + full suite।
- SEC-01–11/14/16–35 এই wave-এ আবার probe হয়নি; আগের verdict
  থাকে, suite তার বিরোধিতা করে না।
- Invite timing শুধু আগের in-memory মাপ; PG/network-এ অমাপা।
- Snapshot-এর পর যা land করেছে (tree তখনো বদলাচ্ছিল: suite
  1930→1960, app-path 14→16, documented 362→478)।
