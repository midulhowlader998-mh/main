# Wave 27 — Security recheck: SEC-12/13/15/36 + invite oracle/timing + terms admin gate

- **Snapshot:** 2026-12-20 16:54–17:08 UTC, Node v24.22.1,
  `~/workspace/main-project` only। এই recheck শুধু এই file আর
  `docs/qa/WAVE27-QA-REPORT-2026-12-20.md` লিখেছে; code বদলায়নি,
  push করেনি। কোনো secret value কোথাও ছাপা হয়নি।
- **পদ্ধতি:** Wave 26 দাবি claim ধরে নিজে probe — full root suite
  শেষ run-এ **1852/1852** (প্রথম run 1836/1837, 1 fail, concurrent Wave 27
  edit; QA report-এ নোট করা), typecheck exit 0, OpenAPI 1002
  operation (269 documented) drift নেই, secret scan 1080 file /
  0 findings; default wiring-এ live HTTP probe (rate-limit on; host
  hook শুধু invitee verified করা আর ops bootstrap, Wave 26 test-এর
  মতোই) invite oracle-এর সব আকারে, terms admin gate-এর সব ভূমিকায়,
  invite rate-limit, restart। Timing-এর জন্য আলাদা rate-limit-off
  instance-এ প্রতি শ্রেণিতে 60টি করে মাপ। আসল
  PostgreSQL/mail/payment/IdP চলেনি — এই workspace-এ সেগুলো নেই
  (`psql`/`postgres`/`docker` binary নেই)।
- **Verdict: নতুন defect ১টি — SEC-37 (medium): invite-by-identifier
  response uniform হলেও owner-এর invite list দিয়ে existence oracle
  পুরোপুরি খোলা, accountId সহ। SEC-36 ⚠️ partial, অনেক এগিয়েছে
  (admin publish route live), কিন্তু কার্যকর terms এখনো placeholder।
  SEC-12/13/15 তিনটাই ⚠️ partial — SEC-13 app-path 3/39 থেকে 9/39,
  SEC-15-এ invite bucket যোগ হয়েছে; তবু default off / আসল external
  system-এ অপ্রমাণিত।**

| ID | অবস্থা | এক লাইনে |
|---|---|---|
| **SEC-37 invite list oracle** | 🆕 **open, medium** | 202 uniform, কিন্তু `GET /tenants/:id/invites`-এ verified/active target-এর invite + আসল `accountId` দেখা যায়; ghost/unverified/member-এ list খালি |
| SEC-12 identity/mail | ⚠️ partial | Mail-proof PENDING/exit 2, register `not_configured`; email-invite-এর verified শর্ত পূরণের mail পথই default-এ নেই |
| SEC-13 RLS/roles | ⚠️ partial, এগিয়েছে | App-path 9/39 module (আগে 3/39); platform migration + runtime roles opt-in/default off; আসল PG apply/denial proof নেই |
| SEC-15 rate-limit | ⚠️ partial, এগিয়েছে | Invite bucket 30/15 min/IP live প্রমাণিত (30×202 → 429); shared PG store wired কিন্তু আসল PG/multi-instance proof নেই |
| SEC-36 terms placeholder | ⚠️ partial, এগিয়েছে | Admin register/effective route + hash pin + re-consent + readiness gate live; কার্যকর version এখনো placeholder v1, আসল text publish হয়নি |

## SEC-37 — নতুন, open, medium: invite list-ই oracle

Wave 26-এর নকশা: `POST /tenants/:id/members/invite` সবসময়
202 `{inviteSent:true}` — সেটা সত্যি, নিজে মেপেছি: verified email,
ghost email, already-member email, unverified email, ghost handle,
unverified handle — **6 ক্ষেত্রেই 202, body 79 byte, Set-Cookie 0**,
কোনো id নেই। Actor-side ব্যর্থতা (malformed 400, ভুল role 400,
outsider/plain-member 403, anon 401) target-নিরপেক্ষ। Resolver-এর
শর্তও ঠিক: email-এ verified + not-closed, handle-এ active
(`identity/service.ts` `resolveAccountIdForInvite`)।

কিন্তু আক্রমণটা response-এ নয়, পরের ধাপে। Fresh tenant বানিয়ে
একটা করে identifier probe করে owner হিসেবে
`GET /tenants/:id/invites` দেখলেই:

| Probe identifier | Invite response | Owner-এর list |
|---|---|---|
| ghost email | 202 `{inviteSent:true}` | **0টি** |
| verified email | 202 `{inviteSent:true}` | **1টি, target-এর আসল `accountId` সহ** |
| unverified email | 202 `{inviteSent:true}` | **0টি** |
| already-member email | 202 `{inviteSent:true}` | **0টি** |
| verified handle | 202 `{inviteSent:true}` | **1টি, একই `accountId`** |

অর্থাৎ যেকোনো tenant owner/admin (নিজের tenant বানানোই যথেষ্ট)
যেকোনো email/handle সম্পর্কে জানতে পারে: account আছে কিনা, email
verified কিনা / handle active কিনা, আর তার স্থায়ী `accountId` —
যা দিয়ে পরে accountId-ভিত্তিক invite/member পথে সরাসরি লক্ষ্য করা
যায়। কারণটা গঠনগত: identifier-invite সফল হলে আসল invite row তৈরি
হয়, আর `listInvites` (`tenant/service.ts:536`) pending invite-এর
`accountId` সহ সব দেখায় (`inviteView`, service.ts:459)। Response
uniform করা হয়েছে, কিন্তু পার্শ্ব-প্রতিক্রিয়া (list-এ row) uniform
করা হয়নি — oracle সেখানেই।

সীমাবদ্ধতা যা severity medium রাখে: authenticated tenant
owner/admin লাগে; invite bucket 30/15 min/IP (নিজে মেপেছি:
30×202 → 429) গতিকে সীমিত করে, যদিও প্রতি probe-এ মাত্র 1টি
invite খরচ হয় আর list GET-এ strict bucket নেই; ফাঁস হওয়া তথ্য
existence/verified অবস্থা + accountId, credential বা content নয়।
তবু "oracle-safe" দাবি এই আকারে ভুল, এবং Wave 26 test শুধু
response আকার মিলিয়েছে, list পথটা পরীক্ষা করেনি — তাই gate সবুজ
থেকেও defect রয়ে গেছে।

Fix-এর দিক (code বদল এই recheck-এর scope নয়): identifier দিয়ে
তৈরি invite owner-এর list-এ `accountId` সহ দেখানো যাবে না — হয়
ওই invite-গুলো list থেকে আড়াল/অনামা (revoke-এর জন্য অনামা handle
দিয়ে), নয়তো দাবি তুলে নিয়ে সৎভাবে document করা যে tenant admin
target-এর অস্তিত্ব জানতে পারে। যেটাই হোক, fix-এর পর fresh-tenant
probe-এ list আকার সব শ্রেণিতে মেলাতে হবে, শুধু 202 নয়।

### Timing

Rate-limit-off instance-এ প্রতি শ্রেণিতে 60টি invite, ক্রম ঘুরিয়ে:
median existing **6.79 ms**, ghost **7.89 ms**, already-member
**6.13 ms**, unverified **5.21 ms**; p90 যথাক্রমে 28.3 / 28.9 /
23.0 / 23.0 ms (localhost, in-memory, CPU-ভাগ করা VM)। এই মাপে
শ্রেণি আলাদা করার মতো signal নেই — existing-এর median ghost-এর
চেয়ে বেশিও নয়। কিন্তু construction constant-time নয়: existing
পথে resolver-এর পর `inviteMember`-এর বাড়তি repo পড়া/লেখা হয়,
ghost পথে হয় না (`tenant/service.ts:629-642`); আসল PostgreSQL-এ
সেই বাড়তি query/write-এর খরচ network/DB latency-তে মাপা যেতেও
পারে — সেটা এখানে অপ্রমাণিত, PG proof-এর সঙ্গে মাপতে হবে।
ব্যবহারিকভাবে SEC-37 list oracle থাকতে timing আক্রমণের দরকারই
পড়ে না; list fix হলে timing আবার দেখতে হবে।

## Terms admin gate — ঠিকঠাক (live probe)

`GET/POST /identity/terms/versions` ও
`POST .../versions/:version/effective`:

- Anon GET **401**; সাধারণ member তিনটাই **403**।
- `platform_ops` GET **200** (`platform.audit.read`) কিন্তু
  register/effective **403** — `platform.terms.manage` super-admin
  only, catalog-এ `sensitive:true, delegatable:false`
  (`rbac/catalog.js:66`)। Handler নিজেও permission আবার যাচাই করে
  (`identity/routes.ts:1060,1080`) — শুধু route gate-এর ওপর ভরসা নয়।
- Super-admin: v1 placeholder effective, readiness `ok:false`;
  hash mismatch register **422** ও কিছু বদলায়নি; v2 (probe fixture)
  register 201 draft; ভুল content-এ effective 422; সঠিক content-এ
  200, ready-তে `terms:{ok:true}`; placeholder-সম্মত member-এর
  `requiresReconsent:true`; retired v1 ফেরত আনা **409**।
- কোনো bypass মেলেনি এই probe-এ: placeholder-কে real বানানো,
  hash ছাড়া publish, staff দিয়ে publish — সব fail-closed।

## SEC-36 — partial, এগিয়েছে (route তৈরি, text বাকি)

Wave 24-এ আপত্তি ছিল কার্যকর একমাত্র version placeholder, publish
করার পথই ছিল না। এখন admin route, hash pin, re-consent,
readiness gate — সব live প্রমাণিত (উপরে)। বাকি শুধু আসল সিদ্ধান্ত:
আসল terms text publish করে v1 retire করা। Default boot-এ এখনো
placeholder v1 effective, register-এ
`consentKind:"placeholder-consent"` সৎভাবে বলা হয়, ready-তে
`terms:{ok:false}` — অর্থাৎ system নিজে জানে সে প্রস্তুত নয়।
আসল user নেওয়ার আগে publish + placeholder-সম্মত account-দের
re-consent বাধ্যতামূলক। Severity low-ই থাকে, কিন্তু এখন এটা
code-এর ঘাটতি নয়, operator সিদ্ধান্তের অপেক্ষা।

## SEC-12 — partial (অপরিবর্তিত)

- `node tools/mail-proof.mjs` env ছাড়া: **exit 2, PENDING,
  sent 0, accepted 0** — সৎ, success সাজায় না।
- Default register: `verificationDelivery:"not_configured"`।
- নতুন যোগসূত্র: email-invite শুধু verified account-এ পৌঁছায়
  (squatting ঠেকাতে ঠিক সিদ্ধান্ত), অথচ verify করার mail পাঠানোর
  পথই default-এ নেই — অর্থাৎ mail provider না এলে email-invite
  কার্যত মৃত, handle-invite-ই একমাত্র পথ (তাও active account লাগে)।
- বাকি: আসল provider + harness দিয়ে acceptance/inbox delivery,
  তারপর register→verify→login→email-invite পুরো পথ।

## SEC-13 — partial, এগিয়েছে (9/39; proof নেই)

- App-path (`main_app` + `app.tenant_id`) এখন **9/39 module**
  (audit, chat, exam, files, institution, language, learning,
  notifications, support; `postgres-wiring.js` POSTGRES_APP_PATH_MODULES)
  — Wave 24-এর 3/39 থেকে বেড়েছে। বাকি 30 service path-এ, কারণ
  code-এ counted আকারে লেখা (global-registry, snapshot-hydrate,
  money-deferred billing/wallet)।
- তবু: `DATABASE_APPLY_PLATFORM_MIGRATION` ও
  `DATABASE_RUNTIME_ROLES` দুটোই opt-in, default off; default boot
  in-memory, ready 503 (`persistence:{ok:false}`) — fail-closed,
  কিন্তু RLS দাবি করা যাবে না।
- আসল PG proof এখনো নেই: apply/rollback, `main_app` cross-tenant
  denial, restart-survival কখনো চলেনি (workspace-এ PG binary নেই;
  test recording fake দিয়ে, সৎভাবে label করা)। Tenant module নিজে
  global-registry বলে service path-এ — SEC-37-এর list oracle
  RLS দিয়ে বন্ধ হতো না, ওটা application স্তরের defect।

## SEC-15 — partial, এগিয়েছে (invite bucket live; proof নেই)

- Invite bucket যোগ হয়েছে: `POST /tenants/:id/members(/invite)`
  strict bucket **30/15 min/IP** (`rate-limit.js:216`), live মাপা:
  30×202 → **429**। My-invites GET strict bucket-এ নেই (global/
  account bucket-ই) — নিজের list পড়া বলে ঠিক আছে।
- DB mode-এ shared PG store auto-wire + table/privilege না থাকলে
  boot abort (Wave 24-এ যাচাই করা, code অপরিবর্তিত); RBAC audit
  cap 10,000 (`rbac/service.js:27`) আছে।
- বাকি: আসল PG-তে multi-instance counter proof। Invite bucket
  per-IP বলে IP ঘোরালে SEC-37 probing-এর গতি বাড়ে — account
  bucket (600/min) আছে, কিন্তু invite-নির্দিষ্ট per-account সীমা
  নেই; SEC-37 fix-এর সময় এটাও দেখা উচিত।

## বাকি কাজ (priority অনুযায়ী)

1. **SEC-37:** identifier-invite owner list থেকে আড়াল/অনামা করা
   বা দাবি সংশোধন; fresh-tenant probe দিয়ে list আকার মেলানো;
   সঙ্গে invite per-account সীমা বিবেচনা।
2. **আসল PostgreSQL proof** (SEC-13/15 + QA P0): platform migration
   apply, `main_app` denial, app-path 9/39 থেকে বাড়ানো (money pair
   সহ), shared rate-limit multi-instance, restart-survival, rollback;
   সেই সঙ্গে invite timing PG-তে মাপা।
3. **SEC-12:** আসল mail provider + acceptance/inbox proof,
   register→verify→login→email-invite।
4. **SEC-36:** আসল terms text publish, v1 retire, re-consent।
5. Deployment: durable audit/MFA key; pushed tree-তে CI `security`
   job green-এর প্রমাণ (0-commit checkout থেকে অসম্ভব)।

## যা যাচাই হয়নি (সৎ সীমা)

- আসল PostgreSQL/mail/payment/AI/IdP চলেনি; probe local HTTP +
  code read + full suite।
- SEC-01–11/14/16–35 এই wave-এ আবার probe হয়নি; আগের verdict
  থাকে, suite তার বিরোধিতা করে না।
- Invite timing শুধু in-memory localhost-এ; PG/network-এ অমাপা।
- Snapshot-এর পর যা land করেছে (tree তখনো বদলাচ্ছিল)।
