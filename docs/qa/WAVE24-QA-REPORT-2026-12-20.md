# Wave 24 QA Report — MAIN (main-project): full suite + live probe

- তারিখ/snapshot: 2026-12-20 16:01–16:09 UTC (22:01–22:09 Asia/Dhaka),
  Node v24.22.1। Scope শুধু `~/workspace/main-project` (UKEEA থেকে আলাদা)।
  QA শুধু এই file আর `docs/security/WAVE24-SECURITY-RECHECK.md` লিখেছে;
  code বদলায়নি, push করেনি।
- পদ্ধতি: Wave 23 দাবি (gate 1763/1763, push 2704997) দাবি হিসেবেই ধরে
  নিজে আবার চালানো — full root suite, typecheck, syntax, OpenAPI drift,
  secret scan, আর default wiring-এ (`createWiredApp({loadModuleCode:false})`,
  ephemeral port, test double নেই) live HTTP probe: health/ready/modules,
  register→login→MFA enroll/confirm→backup codes, দুই ধাপের MFA challenge
  login, terms endpoint, identity kill-switch freeze, restart।
- সতর্কতা: probe চলার সময় অন্য Wave 24 dev-রা একই tree-তে কাজ করছিলেন
  (file mtime প্রমাণ)। প্রথম suite run-এ (16:01 UTC) **1722/1734, 12 fail**
  ছিল (OpenAPI drift, web/mobile terms/MFA count mismatch, tenant app-path
  role test) — মাঝপথের edit-এর ছবি। শেষ run-এ (16:05–16:08 UTC) suite
  সবুজ। সব সংখ্যাই snapshot-এর; quote করার আগে আবার চালাতে হবে।
  এই checkout-এ git-এ এখনো **0 commit, 15টি top-level entry untracked**,
  তাই push 2704997 এখান থেকে যাচাই করা যায়নি।

## Verdict

Wave 23-এর কাজ বাস্তব: SEC-35 MFA second factor live HTTP-তে পুরোপুরি
কাজ করে (নিচে), identity kill-switch freeze-এ registration বন্ধ হলেও
login চলে, terms registry wired, suite শেষ run-এ **1785/1785**।
তবু **production-ready নয়**: default persistence in-memory
(**restart data-loss আবার প্রমাণিত**, `/health/ready` সৎভাবে 503),
default mail `MAIL_PROVIDER=none` (register-এ
`verificationDelivery:"not_configured"`, mail-proof harness নিজেই
PENDING বলে exit 2), আসল PostgreSQL-এ কোনো migration কখনো চলেনি
(এই workspace-এ `psql`/`postgres`/`docker` binary নেই), licensed
wallet/payment provider নেই, terms এখনো v1 placeholder।
**Customers 0, revenue 0, pilot 0।**

## Counted evidence (নিজে চালানো)

- Root `npm test` শেষ run: **1785/1785 pass, 0 fail/cancelled/skipped/
  todo, 167 s** (Wave 23 gate দাবি 1763; tree বেড়েছে)। Disk-এ 171টি
  test file। প্রথম run-এর 12 fail উপরে নোট করা — concurrent edit।
- Typecheck: `npm run typecheck` **exit 0**।
- Syntax: `npm run check:syntax` **612/612 file parse**।
- OpenAPI: `npm run openapi:check` → **ok, 997 operation (90টির আসল
  body schema, 907 envelope-only), 856 path, 40 module, drift নেই**
  (Wave 23: 49 documented; এখন 90 — Wave 24 কাজ চলমান)।
- Secret scan: `python3 tools/secret_scan.py` → **1054 file scanned,
  0 findings**, exit 0।
- Migration disk-এ: module dir-এ 202টি `.sql` file (up+down) +
  `packages/db/migrations` platform scope। আসল PostgreSQL-এ apply
  এখনো হয়নি।

## Live HTTP probe (default wiring, double নেই)

- `GET /health` 200 `{status:"ok"}`; `/health/ready` **503** —
  auth/rbac/csrf/rateLimit/modulesLoaded/modulesWired ok,
  **`persistence:{ok:false}`**। `/health/modules` 200: discovered 39,
  loaded 39, loadFailed 0, wired 39, `wiredRoutes: 997`।
- Register 202 `{accepted:true, emailVerified:false,
  verificationDelivery:"not_configured"}`; MFA ছাড়া login 200,
  `mfaRequired:false`, session cookie আছে — regression নেই।
- Terms: anon `GET /api/v1/identity/terms` 200
  `{version:"v1", placeholder:true, contentRef:null,
  acceptedVersions:["v1"]}`; login অবস্থায় `/identity/terms/me` 200
  `acceptedVersion:"v1", hasAcceptedCurrent:true, placeholder:true`;
  ভুল `termsVersion:"v999"` দিয়ে register **400 VALIDATION_ERROR**।
  অর্থাৎ wiring ঠিক, কিন্তু কার্যকর terms এখনো placeholder-ই।
- MFA দুই ধাপের login (বিস্তারিত security recheck-এ): enroll 201 →
  confirm 200 `enabled:true` → backup codes 10টি। Logout-এর পর
  password-only login 200 কিন্তু `mfaRequired:true`,
  `methods:["totp","backup_code"]`, **কোনো Set-Cookie-ই নেই**
  (session cookie নেই), response-এ `accountId` নেই, challenge মেয়াদ
  5 মিনিট। Challenge অবস্থায় profile **401**; challenge token-কে
  `__Host-session` cookie হিসেবে বসালেও **401**। দ্বিতীয় ধাপে backup
  code দিলে 200 + session cookie + profile 200।
- Kill-switch freeze: ops `registration` flag বন্ধ করলে (200) নতুন
  register **503 MODULE_DISABLED**, অথচ বিদ্যমান user-এর login প্রথম
  ধাপ 200 (challenge), দ্বিতীয় ধাপ 200, profile 200 — freeze-এ login
  পুরোপুরি চলে। Revive-এর পর register আবার 202।
- **Restart data-loss আবার প্রমাণিত:** instance বন্ধ করে নতুন instance-এ
  একই credential দিয়ে login **401 AUTH_INVALID**, ready আবার 503।
  Default persistence এখনো in-memory — এটাই P0।

## আগের QA defect — এখনকার অবস্থা

| আগের defect | এখন | প্রমাণ |
|---|---|---|
| P0 persistence in-memory | ❌ OPEN | Restart loss আবার প্রমাণিত; ready 503। Boot platform migration opt-in (`DATABASE_APPLY_PLATFORM_MIGRATION=1`) + runtime roles (`DATABASE_RUNTIME_ROLES=on`, pilot 3/39 module main_app path) code-এ আছে, default off, আসল PG proof নেই |
| P0 mail provider নেই | ⚠️ PARTIAL | `tools/mail-proof.mjs` harness আছে; env ছাড়া নিজেই PENDING/exit 2, register `not_configured`। আসল mailbox proof নেই |
| P1 SEC-35 MFA enforce হয় না | ✅ FIXED | Live probe: password-only-তে session নেই, step-up/reissue-এ factor বাধ্যতামূলক (security recheck) |
| P1 CI green অপ্রমাণিত | ❌ OPEN | 0 local commit; push 2704997/CI run এখান থেকে যাচাই অসম্ভব |
| P1 external provider অনুপস্থিত | ❌ OPEN | Licensed wallet/payment, AI, file storage/scan, DNS/SSL default-এ নেই; সৎ refusal |
| P1 mobile screen-model মাত্র | ❌ OPEN | Native shell/device proof নেই; Wave 23-এ MFA challenge + terms + payout model যোগ হয়েছে মাত্র |
| P2 RBAC audit log uncapped | ✅ FIXED | `auditLogMaxEntries` default 10,000 (`rbac/service.js:27`), overflow trim |
| P2 TERMS_VERSION "v1" placeholder | ⚠️ PARTIAL | Registry wired + endpoint live, কিন্তু কার্যকর version এখনো placeholder v1, `contentRef:null` |
| P2 OpenAPI body schema envelope-only | ⚠️ PARTIAL | 90/997 আসল schema, 907 এখনো envelope-only |

## বর্তমান defect list (priority অনুযায়ী)

### P0 — আসল ব্যবহার আটকায়
1. **Default in-memory persistence; restart-এ সব হারায়** (আবার প্রমাণিত)।
   আসল PostgreSQL-এ সব migration apply/rollback +
   register→restart→login survival কখনো চলেনি।
2. **Mail provider configure করা নেই।** Verification/recovery mail
   পৌঁছায় না; mail-proof harness PENDING।

### P1 — আসল ব্যবহারের আগে ঠিক করতে হবে
3. **CI/push অপ্রমাণিত এই checkout থেকে** (0 commit)। Pushed tree-তে
   একটা green CI run দেখাতে হবে।
4. **External provider অনুপস্থিত** (licensed wallet/payment, AI, file
   storage/scan, DNS/SSL) — flow-গুলোই নেই, শুধু সৎ refusal আছে।
5. **Mobile screen-model মাত্র** — native shell/device proof নেই;
   app বলে চালানো যাবে না।
6. **Runtime roles/platform migration default off + pilot মাত্র 3/39
   module** main_app path-এ; বাকি 36 module service path-এ (SEC-13)।

### P2/P3 — consistency / নজরদারি
7. Terms placeholder v1 কার্যকর (SEC-36, security recheck);
   OpenAPI 907/997 envelope-only; `wiredRoutes` built-in সহ গোনে;
   default wiring-এ ephemeral audit chain key + MFA encryption key।

## যা যাচাই হয়নি (pass ধরে নেওয়া যাবে না)

- আসল PostgreSQL apply/rollback/restart-survival/RLS denial; আসল
  mail/payment/push/AI provider; green GitHub CI run; push 2704997।
- Browser/visual/mobile-device QA; 997 route-এর প্রতিটা আলাদা করে;
  suite-এর বাইরে load/concurrency; penetration; accessibility।
- 16:09 UTC snapshot-এর পর যা land করেছে।

## প্রস্তাবিত fix order

1. Throwaway আসল PostgreSQL: সব module migration + platform scope
   apply, `main_app` হিসেবে cross-tenant RLS denial, `DATABASE_URL` +
   runtime roles on করে register→restart→login survival, rollback
   পরিষ্কার; ready 200 শুধু সত্যিই durable হলে (P0-1)।
2. আসল mail provider; `tools/mail-proof.mjs` দিয়ে provider acceptance
   + inbox-এ পৌঁছানো প্রমাণ, তারপর register→verify→login (P0-2)।
3. Pushed tree-তে green CI run-এর প্রমাণ (P1-3); runtime roles pilot
   3/39 থেকে সব module-এ বাড়ানো (SEC-13)।
4. আসল terms text publish করে placeholder v1 retire করা (SEC-36)।
