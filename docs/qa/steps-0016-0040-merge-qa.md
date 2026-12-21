# ধাপ ১৬–৪০ coordinator-merge QA (passkey wiring + OpenAPI drift)

তারিখ: ২০২৬-১২-২১ (Asia/Dhaka)। ভূমিকা: coordinator-merge।
push হয়নি। গ্রাহক ০, আয় ০, পাইলট ০ — কোনো ট্র্যাকশন দাবি নয়।

## রায়

**Merge সবুজ (কোড-স্তর)।** OpenAPI `SPEC_DRIFT` বন্ধ: ৬টি passkey
operation এখন নথিভুক্ত, `openapi:check` drift ছাড়া পাস, পুরো-repo
`npm test` **২,২৬৫/২,২৬৫ পাস**, typecheck প্রস্থান কোড ০।
প্রান্ত-থেকে-প্রান্ত (আসল ডিভাইস/ডোমেইন/DB) এখনো আটকানো (§৫)।

## ১. Collision যাচাই — ফাইল স্থির কিনা

শুরুতে (২০২৬-১২-২০ ২০:৩২:৫৬ UTC) সমান্তরাল passkey wiring তখনো
লেখা চলছিল: `passkey-wiring.js` mtime ২০:৩১:০৭, `wiring.js`
২০:৩১:৪৫, `server.js` ২০:৩১:৫২, তারপর
`tests/passkey-wiring.test.js` ২০:৩৩:৩০-এ বদলায়। তাই merge কাজ
থামিয়ে অপেক্ষা করা হয়। শেষ কোড-বদল ২০:৩৪:২৮ UTC
(`tests/openapi.test.js`); ২০:৩৭:১৬ UTC-তে ২.৫ মিনিটের বেশি
কোনো বদল না দেখে স্থির ধরা হয় এবং hash নথিভুক্ত করা হয়:

- `passkey-wiring.js` sha256 `4201b671…e76d14`
- `wiring.js` sha256 `0af90588…ee68`

পুরো merge জুড়ে এই দুই hash অপরিবর্তিত ছিল (শেষে আবার মিলিয়ে
দেখা)। merge চলাকালে শুধু অন্য দলের QA/Security প্রতিবেদন
(`steps-0016-0040-final-qa.md`, `-final-security.md`) এসেছে, কোড
বদলায়নি।

## ২. Passkey wiring সম্পূর্ণ কিনা — নিজে চালানো প্রমাণ

- **উপসেট পরীক্ষা:** server tests + passkey core tests একসঙ্গে
  `node --import ./tools/test-setup.mjs --test
  "apps/api/src/server/tests/*.test.js"
  "apps/api/src/modules/identity/passkey/*.test.ts"` —
  **৪১৭ চলল, ৪১৭ পাস, ০ ব্যর্থ, ০ skipped** (১২৮.৬ সেকেন্ড)।
  এর মধ্যে `passkey-wiring.test.js`-এর আসল-HTTP register → login →
  list → revoke, unconfigured 503, আংশিক config-এ boot ব্যর্থ ও
  declared rate-limit পরীক্ষা আছে।
- **নিজের real-HTTP smoke** (repo-র বাইরে `/tmp/passkey-smoke.mjs`,
  `createWiredApp`, in-memory):
  - Configured (`WEBAUTHN_RP_ID=example.com` ইত্যাদি):
    `app.passkey = {configured:true, rpId:"example.com",
    repoMode:"in-memory", auditBound:false}`;
    `POST /api/v1/auth/passkey/login/options` (Origin
    `https://example.com`) → ২০০, challenge string, `rpId`
    example.com, `userVerification:"required"`,
    `allowCredentials:[]`।
  - **Rate limit:** server bucket প্রশস্ত রেখে শুধু declared bucket
    (৩০/১৫মিনিট/IP) পরীক্ষা — প্রথম ৩০টি ২০০, ৩১তম **৪২৯
    `RATE_LIMITED`**। ভুল Origin → ৪০৩।
  - **Unconfigured** (`WEBAUTHN_*` অনুপস্থিত):
    `app.passkey = {configured:false, rpId:null, repoMode:null,
    auditBound:false}`; same-origin ও Origin-ছাড়া
    `login/options` → **৫০৩ `MODULE_DISABLED`,
    `details:{reason:"not_configured"}`** — কোনো ভুয়া options নয়।
  - লক্ষ করা সূক্ষ্মতা: unconfigured অবস্থায় cross-origin Origin
    পাঠালে app-স্তরের Origin/CSRF পরীক্ষা handler-এর আগে **৪০৩
    `CSRF_FORBIDDEN` (`origin_mismatch`)** দেয় (সব route-এরই
    সাধারণ আচরণ; configured RP origin CORS allowlist-এ যোগ হয়
    বলে configured অবস্থায় এটা ঘটে না)। সৎ-503 দাবি তাই
    same-origin/CORS-অনুমোদিত অনুরোধের জন্য প্রমাণিত।

## ৩. OpenAPI overrides (৬ operation) ও drift

সৎ নথি: overrides এই merge এজেন্ট লেখেনি — অপেক্ষার সময়
সমান্তরাল এজেন্ট ২০:৩৪:১৩ UTC-তে
`apps/api/src/server/openapi-overrides/identity.js`-এ ৬টি passkey
override বসিয়ে ২০:৩৪:১৪-তে regenerate ও ২০:৩৪:২৮-তে
`openapi.test.js`-এর গণনা হালনাগাদ করে। এই merge-এর কাজ ছিল
সেগুলো যাচাই করা, নিজে আবার লেখা নয় (দ্বৈত লেখা collision হতো):

- ৬টি key-ই আছে: `POST …/passkey/register/options`,
  `POST …/passkey/register/verify`, `POST …/passkey/login/options`,
  `POST …/passkey/login/verify`, `GET /api/v1/auth/passkeys`,
  `DELETE /api/v1/auth/passkeys/:id` — বিদ্যমান প্যাটার্নেই
  (`obj/ok/err/jsonBody` helper, declared rate limit ও ৫০৩
  not-configured বর্ণনাসহ)। identity override মোট ২০ operation,
  header-এর গণনার সঙ্গে মেলে।
- `npm run openapi:check` → **পাস, drift নেই**: ১,০২০ operation
  (৫৪৪ real body schema, ৪৭৬ envelope-only), ৮৭৮ path, ৪০ module,
  ৬,১৫৬,১০৩ byte।
- `npm run openapi:generate` আবার চালালে `docs/api/openapi.json` ও
  ১৮টি part **byte-identical** (sha256 মিল ১৯/১৯) — regenerate
  idempotent, হাতে-বদলানো spec নয়।
- Generated doc-এ ৬টিরই security ঠিক: public login দুটিতে
  `security:[]`, authenticated চারটিতে document security উত্তরাধিকার;
  প্রতিটিতে ২০০/৪০১/৪০৩/৪২৯/৫০৩ যথাযথ।
- Hardcoded গণনা: `openapi.test.js`-এ ৫৪৪ ইতিমধ্যে হালনাগাদ;
  repo জুড়ে পুরোনো ১,০১৪/৫৩৮/৮৭২/৪৭০ গণনার আর কোনো উল্লেখ
  grep-এ মেলেনি।

## ৪. পুরো-repo গেট

| গেট | ফল |
|---|---|
| server + passkey উপসেট | ৪১৭/৪১৭ পাস |
| `npm run openapi:check` | পাস, drift নেই (১,০২০ op / ৮৭৮ path) |
| `npm run typecheck` | প্রস্থান কোড ০ (৭২.৫ সেকেন্ড) |
| `npm test` (পুরো repo) | **২,২৬৫ চলল, ২,২৬৫ পাস, ০ ব্যর্থ, ০ skipped, ০ todo** (২৬৯.৫ সেকেন্ড, প্রস্থান কোড ০) |

## ৫. সৎ blocked তালিকা (প্রমাণিত নয়)

1. **আসল ডিভাইস/ব্রাউজার WebAuthn** — পরীক্ষা software
   test-authenticator (আসল ES256 স্বাক্ষর) দিয়ে; আসল ফোন/ব্রাউজার
   ceremony, attestation ও platform authenticator অপ্রমাণিত।
2. **আসল RP ডোমেইন + deployment env** — `WEBAUTHN_RP_ID/
   WEBAUTHN_RP_NAME/WEBAUTHN_ORIGINS` আসল ডোমেইনে বসানো হয়নি;
   env ছাড়া passkey সৎভাবে বন্ধ (৫০৩) থাকে।
3. **Live PostgreSQL** — migration identity 0007 ও
   `PostgresPasskeyRepository` আসল DB-তে প্রয়োগ/প্রমাণ হয়নি;
   smoke ও পরীক্ষা in-memory মোডে (credential process মরলে মরে)।
4. **Audit binding** — smoke-এ `auditBound:false`; audit module +
   chain tenantId inject না করলে passkey event audit chain-এ যায়
   না (কোড সেটা দাবিও করে না)।
5. **ক্লায়েন্ট UI** — web/mobile-এ passkey ceremony UI এই merge-এ
   যাচাই হয়নি।
6. **Push হয়নি** — নির্দেশ অনুযায়ী; এই checkout-এ git-এ কোনো
   commit-ই নেই (সব ফাইল untracked), তাই push coordinator-এর
   auto-push ধাপের হাতে।
