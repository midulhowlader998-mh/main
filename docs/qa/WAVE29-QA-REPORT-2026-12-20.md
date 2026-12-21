# Wave 29 QA Report — MAIN (main-project): SEC-37 blind invite, ops summary gate

- তারিখ/snapshot: 2026-12-20 17:45–18:00 UTC (23:45–24:00 Asia/Dhaka),
  Node v24.22.1। Scope শুধু `~/workspace/main-project` (UKEEA থেকে আলাদা)।
  QA শুধু এই file আর `docs/security/WAVE29-SECURITY-RECHECK.md` লিখেছে;
  code বদলায়নি, push করেনি।
- পদ্ধতি: Wave 28 দাবি (gate 1884/1884, push f47b0fd, SEC-37 blind
  invite row fix, app-path 14/39, OpenAPI 362 documented) দাবি হিসেবেই
  ধরে নিজে আবার চালানো — full root suite (দুইবার), typecheck, syntax,
  OpenAPI drift, secret scan, mail-proof, আর default wiring-এ
  (`createWiredApp({loadModuleCode:false})`, ephemeral port, rate-limit
  on) live HTTP probe। দুটি host hook শুধু: invitee-কে email-verified/
  active করা (mail `not_configured` বলে mailed token-এর বিকল্প) আর ops
  super-admin bootstrap।
- সতর্কতা (গুরুত্বপূর্ণ): probe চলার সময় অন্য Wave 29 dev-রা একই
  tree-তে কাজ করছিলেন — সংখ্যা snapshot চলাকালেই বদলেছে। প্রথম suite
  run (17:45 UTC শুরু) **1927/1930, 3 fail** (OpenAPI drift: নতুন 3টি
  session route undocumented; override file count 33≠31; mobile i18n
  parity-তে নতুন key) — তিনটাই মাঝপথের concurrent edit, পরে মিলে
  গেছে। একবার syntax-এও `openapi.test.js`-এ duplicate identifier-এ
  674/675 ছিল, পরে 676/676। Wave 28-এর 14/39 app-path snapshot-এ
  **16/39** (miniapps, search যোগ), OpenAPI documented 362 থেকে
  **478**। সব সংখ্যাই snapshot-এর; quote করার আগে আবার চালাতে হবে।
  এই checkout-এ git-এ এখনো **0 commit**, তাই push f47b0fd এখান থেকে
  যাচাই করা যায়নি।

## Verdict

**SEC-37 বন্ধ — live probe-এ প্রমাণিত।** চার ক্ষেত্রেই (verified /
ghost / unverified / already-member) owner-এর invite list এখন অভিন্ন:
প্রতিটিতে ঠিক 1টি anonymized entry, `accountId` key-ই নেই। Decline-এ
entry অদৃশ্য হয় না, revoke দুই ক্ষেত্রেই একইভাবে কাজ করে, blind row
accept/decline করা যায় না, quota-ও uniform। Ops summary gate
(SEC-19) ঠিকঠাক: anon/member minimal shape, ops-ই শুধু full detail।
কিন্তু আগের P0 দুটোই আছে: default persistence in-memory
(**restart data-loss আবার প্রমাণিত**, ready 503), default mail নেই
(`not_configured`, mail-proof PENDING/exit 2), আসল PostgreSQL-এ
migration কখনো চলেনি (এই workspace-এ `psql`/`postgres`/`docker`
binary নেই), কার্যকর terms এখনো placeholder v1।
**Production-ready নয়। Customers 0, revenue 0, pilot 0।**

## Counted evidence (নিজে চালানো)

- Root `npm test` শেষ run (17:52–17:56 UTC): **1960/1960 pass,
  0 fail/cancelled/skipped/todo, 258 s, exit 0** (প্রথম run 1927/1930,
  3 fail — concurrent edit, উপরে নোট করা; Wave 28 gate দাবি
  1884/1884)। Disk-এ 191টি test file।
- Typecheck: `npm run typecheck` **exit 0**।
- Syntax: শেষ run-এ **676/676 file parse** (মাঝপথে একবার 674/675)।
- OpenAPI: `npm run openapi:check` → **ok, 1005 operation (478টির
  আসল body schema, 527 envelope-only), 863 path, 40 module, drift
  নেই** (Wave 28 দাবি 362 documented; snapshot-এ 478 — Wave 29 কাজ
  চলমান)। অর্থাৎ documented বেড়েছে, তবু 527/1005 envelope-only।
- Secret scan: `python3 tools/secret_scan.py` → **1138 file scanned,
  0 findings**, exit 0।
- Mail: `node tools/mail-proof.mjs` env ছাড়া **exit 2, PENDING,
  sent 0, accepted 0**; register-এ
  `verificationDelivery:"not_configured"`।
- Migration disk-এ 210টি `.sql` file (up+down)। আসল PostgreSQL-এ
  apply এখনো হয়নি। App-path code-এ গুনে **16/39 module**
  (Wave 28 দাবি 14/39; snapshot-এ miniapps/search যোগ হয়েছে)।

## Live HTTP probe (default wiring)

- `GET /health` 200 `{status:"ok"}`; `/health/ready` **503** —
  auth/rbac/csrf/rateLimit/modulesLoaded/modulesWired ok,
  **`persistence:{ok:false}`, `terms:{ok:false}`** (placeholder)।
  `/health/modules` 200: discovered 39, loaded 39, loadFailed 0,
  wired 39, `wiredRoutes: 1005`।
- Register 202 `{accepted:true, emailVerified:false,
  verificationDelivery:"not_configured",
  terms:{version:"v1", placeholder:true,
  consentKind:"placeholder-consent", contentHash:null}}`।
- **Blind invite — চার ক্ষেত্রে অভিন্ন (SEC-37 fix):** fresh tenant-এ
  একটা করে probe — verified email, ghost email, unverified email,
  already-member (owner) email: চার ক্ষেত্রেই invite response **202
  `{inviteSent:true}`, body 79 byte, Set-Cookie 0**, আর owner-এর
  `GET /tenants/:id/invites` তালিকায় **ঠিক 1টি entry** — একই 8টি key
  (`id, tenantId, source:"identifier", identifier, role, status,
  expiresAt, createdAt`), **`accountId` key নেই, blind flag নেই**।
  Identifier হিসেবে শুধু owner-এর নিজের টাইপ করা ঠিকানাটাই ফেরত
  আসে। ভেতরে শুধু verified ক্ষেত্রেই invite পৌঁছেছে: invitee-র
  my-invites-এ 1টি, unverified/owner-এর খালি, anon **401**।
- **Decline/revoke/quota:** verified invitee decline (200) করার পর
  owner-এর list **byte-identical অপরিবর্তিত** (একই id/shape),
  my-invites খালি; একই identifier আবার invite করলে আবার deliver
  হয় (my-invites 1টি, list তবু 1টি entry)। Ghost entry revoke 200
  `{revoked:true}`, list খালি; verified entry revoke-এ my-invites-ও
  খালি। Blind row id দিয়ে accept/decline চেষ্টা দুটোই **404
  INVITE_NOT_FOUND**। Quota (service-level, cap 2 = owner + 1 slot):
  verified ও ghost দুই ক্ষেত্রেই পরের account invite
  **QUOTA_EXCEEDED** — blind row real invite-এর মতোই slot ধরে।
- **Actor-side ব্যর্থতা target-নিরপেক্ষ:** ভুল role 400, outsider
  invite 403, anon 401, outsider list 404 TENANT_NOT_FOUND।
  (`!!!`-এর মতো identifier handle হিসেবে গৃহীত হয়ে blind row হয়,
  202 — uniform, oracle নয়।)
- **Ops summary gate (SEC-19):** anon ও সাধারণ member-এর
  `/health/ready`-তে শুধু per-check `{ok}` flag, `/health/modules`-এ
  summary শুধু counts (discovered/loaded/wired/wiredRoutes সংখ্যা),
  module entry-তে name/status/wired/routes/loadError-code মাত্র।
  Super-admin (ops) একই route-এ full detail পায়: permission তালিকা,
  wired module নামের তালিকা, entry/language/migrations সহ module
  detail। Member-কে ops detail দেওয়া হয় না — gate ঠিকঠাক।
- **Restart data-loss আবার প্রমাণিত:** instance বন্ধ করে নতুন
  instance-এ একই credential দিয়ে login **401 AUTH_INVALID**, ready
  আবার 503 (persistence/terms false)। Default persistence এখনো
  in-memory — এটাই P0।

## আগের QA defect — এখনকার অবস্থা

| আগের defect | এখন | প্রমাণ |
|---|---|---|
| P0 persistence in-memory | ❌ OPEN | Restart loss আবার প্রমাণিত; ready 503। Platform migration + runtime roles opt-in, default off, আসল PG proof নেই |
| P0 mail provider নেই | ⚠️ PARTIAL | Harness সৎভাবে PENDING/exit 2; register `not_configured`। আসল mailbox proof নেই |
| P1 SEC-37 invite list oracle | ✅ **CLOSED** | চার ক্ষেত্রে owner list অভিন্ন, accountId নেই; decline/revoke/quota uniform (উপরে) |
| P1 CI green অপ্রমাণিত | ❌ OPEN | 0 local commit; push f47b0fd/CI run এখান থেকে যাচাই অসম্ভব |
| P1 external provider অনুপস্থিত | ❌ OPEN | Licensed wallet/payment, AI, file storage/scan, DNS/SSL default-এ নেই; সৎ refusal |
| P1 mobile screen-model মাত্র | ❌ OPEN | Native shell/device proof নেই |
| P1 runtime roles pilot | ⚠️ PARTIAL, এগিয়েছে | App-path snapshot-এ 16/39 module (Wave 28 দাবি 14/39, Wave 27-এ 9/39), তবু default off, 23 module service path-এ, আসল PG denial proof নেই (SEC-13) |
| P2 TERMS placeholder | ⚠️ PARTIAL | Admin route তৈরি (Wave 27 probe), কার্যকর version এখনো placeholder v1, আসল text publish হয়নি (SEC-36) |
| P2 OpenAPI envelope-only | ⚠️ PARTIAL, এগিয়েছে | 478/1005 আসল schema (Wave 28 দাবি 362), 527 এখনো envelope-only |

## বর্তমান defect list (priority অনুযায়ী)

### P0 — আসল ব্যবহার আটকায়
1. **Default in-memory persistence; restart-এ সব হারায়** (আবার
   প্রমাণিত)। আসল PostgreSQL-এ সব migration apply/rollback +
   register→restart→login survival কখনো চলেনি।
2. **Mail provider configure করা নেই।** Verification/recovery mail
   পৌঁছায় না; mail-proof harness PENDING। Email-invite পেতে target-কে
   verified হতে হয়, অথচ verify করার mail-ই যায় না।

### P1 — আসল ব্যবহারের আগে ঠিক করতে হবে
3. **CI/push অপ্রমাণিত এই checkout থেকে** (0 commit)।
4. **External provider অনুপস্থিত** (licensed wallet/payment, AI,
   file storage/scan, DNS/SSL)।
5. **Mobile screen-model মাত্র** — native shell/device proof নেই।
6. **Runtime roles/platform migration default off + app-path 16/39
   module**; বাকি 23 service path-এ (SEC-13)।

### P2/P3 — consistency / নজরদারি
7. Terms placeholder v1 কার্যকর (SEC-36) — admin route তৈরি, আসল
   text publish বাকি; OpenAPI 527/1005 envelope-only।
8. Snapshot চলাকালে tree বদলাচ্ছিল (suite 1930→1960, app-path
   14→16, documented 362→478): parallel কাজে gate সংখ্যা কোন
   snapshot-এর তা সবসময় সময়সহ বলতে হবে, নইলে সংখ্যা মিলবে না।

## যা যাচাই হয়নি (pass ধরে নেওয়া যাবে না)

- আসল PostgreSQL apply/rollback/restart-survival/RLS denial; আসল
  mail/payment/push/AI provider; green GitHub CI run; push f47b0fd।
- Browser/visual/mobile-device QA; 1005 route-এর প্রতিটা আলাদা করে;
  suite-এর বাইরে load/concurrency; penetration; accessibility।
- Invite timing আসল PostgreSQL-এ (code নিজেই সৎভাবে বলে timing
  channel বন্ধ হয়নি; deterministic list oracle বন্ধ)।
- Snapshot-এর পর যা land করেছে (tree তখনো বদলাচ্ছিল)।

## প্রস্তাবিত fix order

1. Throwaway আসল PostgreSQL: সব migration apply, `main_app`
   cross-tenant denial, runtime roles on করে
   register→restart→login survival, rollback; ready 200 শুধু সত্যিই
   durable হলে (P0-1, SEC-13/15)।
2. আসল mail provider + mail-proof দিয়ে acceptance ও inbox delivery,
   তারপর register→verify→login এবং email-invite পুরো পথ (P0-2)।
3. আসল terms text admin route দিয়ে publish, placeholder v1 retire,
   re-consent (SEC-36) — route তৈরি, এখন শুধু সিদ্ধান্ত ও text।
4. Pushed tree-তে green CI run-এর প্রমাণ (P1-3)।
