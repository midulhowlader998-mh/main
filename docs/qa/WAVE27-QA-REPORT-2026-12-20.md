# Wave 27 QA Report — MAIN (main-project): my-invites, invite oracle, terms admin

- তারিখ/snapshot: 2026-12-20 16:54–17:08 UTC (22:54–23:08 Asia/Dhaka),
  Node v24.22.1। Scope শুধু `~/workspace/main-project` (UKEEA থেকে আলাদা)।
  QA শুধু এই file আর `docs/security/WAVE27-SECURITY-RECHECK.md` লিখেছে;
  code বদলায়নি, push করেনি।
- পদ্ধতি: Wave 26 দাবি (gate 1837/1837, push 3156974, my-invites,
  oracle-safe invite by identifier, terms admin route, OpenAPI 197
  documented) দাবি হিসেবেই ধরে নিজে আবার চালানো — full root suite,
  typecheck, syntax, OpenAPI drift, secret scan, mail-proof, আর
  default wiring-এ (`createWiredApp({loadModuleCode:false})`, ephemeral
  port, rate-limit on) live HTTP probe। দুটি host hook শুধু: invitee-কে
  email-verified/active করা (mail `not_configured` বলে mailed token-এর
  বিকল্প, Wave 26 test-এর মতোই) আর ops super-admin bootstrap।
  Timing মাপার আলাদা instance-এ rate-limit off ছিল (নিচে বলা আছে)।
- সতর্কতা: probe চলার সময় অন্য Wave 27 dev-রা একই tree-তে কাজ
  করছিলেন (file mtime প্রমাণ: i18n, openapi-overrides, openapi parts)।
  প্রথম suite run-এ (16:54 UTC শুরু) **1836/1837, 1 fail**
  (`tenant-members.test.js` i18n parity: counted 42, expected 37) —
  মাঝপথের edit; test file 16:57 UTC-তে 42-তে হালনাগাদ হয়। একবার
  syntax check-এ `openapi-overrides.js` মাঝপথের edit-এ parse fail
  (624/625) ছিল, পরে file-টি parse হয়। সব সংখ্যাই snapshot-এর;
  quote করার আগে আবার চালাতে হবে। এই checkout-এ git-এ এখনো
  **0 commit, 15টি top-level entry untracked**, তাই push 3156974
  এখান থেকে যাচাই করা যায়নি।

## Verdict

নতুন কাজের বেশিরভাগ বাস্তব: my-invites live, invite-by-identifier-এর
**response আকার** সত্যিই uniform, terms admin gate ঠিকঠাক বসানো,
OpenAPI documented সংখ্যা বেড়েছে। কিন্তু **"oracle-safe" দাবি টেকে
না**: invite পাঠানোর পর owner নিজের tenant-এর invite list
(`GET /tenants/:id/invites`) দেখলেই বোঝা যায় target আসলেই ছিল কিনা,
সঙ্গে তার `accountId`-ও পাওয়া যায় (নতুন **SEC-37**, security
recheck-এ প্রমাণ)। আর আগের P0 দুটোই আছে: default persistence
in-memory (**restart data-loss আবার প্রমাণিত**, ready 503), default
mail নেই (`not_configured`, mail-proof PENDING/exit 2), আসল
PostgreSQL-এ migration কখনো চলেনি (এই workspace-এ
`psql`/`postgres`/`docker` binary নেই), কার্যকর terms এখনো
placeholder v1 (admin route এসেছে, আসল text আসেনি)।
**Production-ready নয়। Customers 0, revenue 0, pilot 0।**

## Counted evidence (নিজে চালানো)

- Root `npm test` শেষ run: **1852/1852 pass, 0 fail/cancelled/skipped/todo, 231 s** (প্রথম run 1836/1837, 1 fail —
  concurrent edit, উপরে নোট করা; Wave 26 gate দাবি 1837/1837)।
  Disk-এ 182টি test file।
- Typecheck: `npm run typecheck` **exit 0**।
- Syntax: মাঝপথের edit-এ একবার 624/625; শেষ run-এ **626/626 file parse**।
- OpenAPI: `npm run openapi:check` → **ok, 1002 operation (269টির
  আসল body schema, 733 envelope-only), 860 path, 40 module, drift
  নেই** (Wave 26 দাবি 197 documented; snapshot-এ 269 — Wave 27 কাজ
  চলমান)। অর্থাৎ documented বেড়েছে, তবু 733/1002 envelope-only।
- Secret scan: `python3 tools/secret_scan.py` → **1080 file scanned,
  0 findings**, exit 0।
- Mail: `node tools/mail-proof.mjs` env ছাড়া **exit 2, PENDING,
  sent 0, accepted 0**; register-এ
  `verificationDelivery:"not_configured"`।
- Migration disk-এ 208টি `.sql` file (up+down, module +
  `packages/db/migrations`)। আসল PostgreSQL-এ apply এখনো হয়নি।

## Live HTTP probe (default wiring)

- `GET /health` 200 `{status:"ok"}`; `/health/ready` **503** —
  auth/rbac/csrf/rateLimit/modulesLoaded/modulesWired ok,
  **`persistence:{ok:false}`, `terms:{ok:false}`** (placeholder)।
  `/health/modules` 200: discovered 39, loaded 39, loadFailed 0,
  wired 39, `wiredRoutes: 1002`।
- Register 202 `{accepted:true, emailVerified:false,
  verificationDelivery:"not_configured",
  terms:{version:"v1", placeholder:true,
  consentKind:"placeholder-consent", contentHash:null}}` — placeholder
  consent সৎভাবে নাম ধরে বলা হয়, কিন্তু কার্যকর terms এখনো সেটাই।
- **Invite by identifier — response আকার uniform:** verified email,
  ghost email, already-member (owner) email, unverified email, ghost
  handle, unverified handle — 6 ক্ষেত্রেই **202 `{inviteSent:true}`,
  body 79 byte, Set-Cookie 0**। কোনো account/invite id response-এ
  নেই। Actor-side ব্যর্থতা আলাদা ও target-নিরপেক্ষ: malformed
  identifier 400, ভুল role 400, outsider 403, plain member 403,
  anon 401।
- **কিন্তু owner-এর invite list oracle (SEC-37):** fresh tenant-এ
  একটা করে probe — ghost email → owner list **0**; verified email →
  list **1, target-এর আসল `accountId` সহ**; unverified email → **0**;
  already-member → **0**; verified handle → **1, একই accountId**।
  অর্থাৎ 202 uniform হলেও পরের একটা GET-ই existence + verified/active
  অবস্থা + accountId ফাঁস করে। বিস্তারিত security recheck-এ।
- **My-invites:** invitee 200, ঠিক 1টি pending invite (tenant
  slug/name/status, role, expiry সহ); unverified ও owner 200 খালি
  list; anon **401**। অন্যের invite id দিয়ে accept চেষ্টা **404
  INVITE_NOT_FOUND**; নিজের accept **201**, তারপর my-invites খালি;
  একই invite আবার accept **409 INVITE_INVALID**।
- **Invite rate-limit:** default wiring-এ পরপর ghost invite
  **30×202, তারপর 429** (bucket 30/15 min/IP) — probing সীমিত,
  কিন্তু SEC-37-এর প্রতি probe-এ মাত্র 1টি invite লাগে, তাই সীমা
  oracle বন্ধ করে না, শুধু গতি কমায়।
- **Terms admin gate:** anon `GET /identity/terms/versions` 401;
  সাধারণ member GET/POST/effective তিনটাই 403; `platform_ops` GET
  200 (`platform.audit.read`) কিন্তু POST/effective **403**
  (`platform.terms.manage` নেই); super-admin GET 200 — v1 placeholder
  effective, readiness `ok:false`। Hash mismatch register **422**,
  কিছু বদলায়নি; আসল আকারের v2 (probe fixture text, আইনি text নয়)
  register 201 draft, ভুল content-এ effective 422, সঠিক content-এ
  **200 effective**, ready-তে `terms:{ok:true}` (persistence-এর জন্য
  ready তবু 503), পুরনো placeholder-এ সম্মতি দেওয়া member-এর
  `requiresReconsent:true`, retired v1 আবার effective **409**।
  Route সত্যিই কাজ করে — বাকি শুধু আসল terms text publish করা।
- **Restart data-loss আবার প্রমাণিত:** instance বন্ধ করে নতুন
  instance-এ একই credential দিয়ে login **401 AUTH_INVALID**, ready
  আবার 503, terms আবার placeholder v1। Default persistence এখনো
  in-memory — এটাই P0।

## আগের QA defect — এখনকার অবস্থা

| আগের defect | এখন | প্রমাণ |
|---|---|---|
| P0 persistence in-memory | ❌ OPEN | Restart loss আবার প্রমাণিত; ready 503। Platform migration + runtime roles opt-in, default off, আসল PG proof নেই |
| P0 mail provider নেই | ⚠️ PARTIAL | Harness সৎভাবে PENDING/exit 2; register `not_configured`। আসল mailbox proof নেই |
| P1 CI green অপ্রমাণিত | ❌ OPEN | 0 local commit; push 3156974/CI run এখান থেকে যাচাই অসম্ভব |
| P1 external provider অনুপস্থিত | ❌ OPEN | Licensed wallet/payment, AI, file storage/scan, DNS/SSL default-এ নেই; সৎ refusal |
| P1 mobile screen-model মাত্র | ❌ OPEN | Native shell/device proof নেই; my-invites/terms model যোগ হয়েছে মাত্র |
| P1 runtime roles pilot | ⚠️ PARTIAL, এগিয়েছে | App-path এখন 9/39 module (Wave 24-এ 3/39), তবু default off, 30 module service path-এ, আসল PG denial proof নেই (SEC-13) |
| P2 TERMS_VERSION placeholder | ⚠️ PARTIAL, এগিয়েছে | Admin route + hash-pinned publish + re-consent live probe-প্রমাণিত; কার্যকর version এখনো placeholder v1, আসল text publish হয়নি (SEC-36) |
| P2 OpenAPI envelope-only | ⚠️ PARTIAL, এগিয়েছে | 269/1002 আসল schema (Wave 26 দাবি 197), 733 এখনো envelope-only |

## বর্তমান defect list (priority অনুযায়ী)

### P0 — আসল ব্যবহার আটকায়
1. **Default in-memory persistence; restart-এ সব হারায়** (আবার
   প্রমাণিত)। আসল PostgreSQL-এ সব migration apply/rollback +
   register→restart→login survival কখনো চলেনি।
2. **Mail provider configure করা নেই।** Verification/recovery mail
   পৌঁছায় না; mail-proof harness PENDING। এর সরাসরি ফল: email দিয়ে
   invite পেতে হলে target-কে verified হতে হয়, অথচ verify করার
   mail-ই যায় না।

### P1 — আসল ব্যবহারের আগে ঠিক করতে হবে
3. **SEC-37: invite oracle owner-এর invite list দিয়ে** (নতুন,
   live প্রমাণিত)। "Oracle-safe" দাবি এই আকারে ভুল।
4. **CI/push অপ্রমাণিত এই checkout থেকে** (0 commit)।
5. **External provider অনুপস্থিত** (licensed wallet/payment, AI,
   file storage/scan, DNS/SSL)।
6. **Mobile screen-model মাত্র** — native shell/device proof নেই।
7. **Runtime roles/platform migration default off + app-path 9/39
   module**; বাকি 30 service path-এ (SEC-13)।

### P2/P3 — consistency / নজরদারি
8. Terms placeholder v1 কার্যকর (SEC-36) — admin route তৈরি, আসল
   text publish বাকি; OpenAPI 733/1002 envelope-only।

## যা যাচাই হয়নি (pass ধরে নেওয়া যাবে না)

- আসল PostgreSQL apply/rollback/restart-survival/RLS denial; আসল
  mail/payment/push/AI provider; green GitHub CI run; push 3156974।
- Browser/visual/mobile-device QA; 1002 route-এর প্রতিটা আলাদা করে;
  suite-এর বাইরে load/concurrency; penetration; accessibility।
- Invite timing আসল PostgreSQL-এ (local in-memory মাপ security
  recheck-এ; সেখানে signal মেলেনি, কিন্তু construction
  constant-time নয়)।
- Snapshot-এর পর যা land করেছে (tree তখনো বদলাচ্ছিল)।

## প্রস্তাবিত fix order

1. **SEC-37 বন্ধ করা:** identifier দিয়ে পাঠানো invite owner-এর
   list-এ accountId সহ দেখানো যাবে না — হয় ওই invite list থেকে
   আড়াল/অনামা করা, নয়তো "oracle-safe" দাবি তুলে নিয়ে সৎভাবে
   বলা যে tenant admin target-এর অস্তিত্ব জানতে পারে। Fix-এর পর
   fresh-tenant probe আবার চালিয়ে list আকার মেলাতে হবে।
2. Throwaway আসল PostgreSQL: সব migration apply, `main_app`
   cross-tenant denial, runtime roles on করে
   register→restart→login survival, rollback; ready 200 শুধু সত্যিই
   durable হলে (P0-1, SEC-13/15)।
3. আসল mail provider + mail-proof দিয়ে acceptance ও inbox delivery,
   তারপর register→verify→login এবং email-invite পুরো পথ (P0-2)।
4. আসল terms text admin route দিয়ে publish, placeholder v1 retire,
   re-consent (SEC-36) — route তৈরি, এখন শুধু সিদ্ধান্ত ও text।
5. Pushed tree-তে green CI run-এর প্রমাণ (P1-4)।
