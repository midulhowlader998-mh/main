# ধাপ ৪৬–৫০ — সংরক্ষিত নাম: Architect নকশা

## পরিধি ও সীমানা

ব্যবস্থার নিজস্ব নাম, প্রশাসনিক শব্দ ও প্রতারণা ঠেকানোর শব্দ যেন কোনো
ভাড়াটে বা ব্যবহারকারী দখল করতে না পারে — তালিকা ও তার প্রয়োগ এই
বিষয়ের কাজ। বাণিজ্যিক নামের আইনি বিরোধ এখানে নয়; তালিকা শুধু
ব্যবস্থাগত ও প্রতারণা-প্রতিরোধী নাম আটকায়। গ্রাহক ০, আয় ০, পাইলট ০।

**Disjoint সীমানা (সমন্বয়কের নির্দেশ):** শুধু
`apps/api/src/modules/tenant/reserved-names/`-এর নিজস্ব ফাইল ও এই
বিষয়ের তিনটি নথি (architecture/qa/security, steps-0046-0050)।
Shared wiring, OpenAPI, PROGRESS, অন্য বিষয়ের ফাইল — কিছুই ছোঁয়া হয়
না। ফলে বিদ্যমান প্রবেশপথগুলোকে এই যৌথ সেবায় বাঁধা (wiring) এই
ধাপের বাইরে, সমন্বয়কের কাজ; নিচে তার সঠিক তালিকা দেওয়া আছে। সেবা
বানানো মানেই সব পথে প্রয়োগ হয়েছে — এমন দাবি করা হয় না।

## প্রমাণিত ফাঁক (বিদ্যমান কোড চালিয়ে গোনা, ২০২৬-১২-২১)

1. **তিনটি ভিন্ন তালিকা, তিনটি ভিন্ন রায়:** `domains/reserved.js`-এ
   ২১২টি নাম (৫ শ্রেণি), `tenant/slug.ts`-এ ৩৬টি, `identity`-র
   handle-তালিকায় ৩৬টি। domains-এর ১৭৭টি নাম tenant/handle পথে
   নেই: `wallet`, `smtp`, `ns1`, `12345`, `xn--abc` সাবডোমেইন-claim
   পথে (domains) আটকায়, কিন্তু ভাড়াটে-তৈরির slug পথে
   (`normalizeSlug`) ও handle পথে পাস করে। এক পথে আটকানো নাম অন্য
   পথে ঢোকে — ঠিক যা ধাপের বিবরণ নিষেধ করে। আরও তালিকা আছে
   learning/developer/miniapps/site-builder/portfolio/creator-এ,
   প্রতিটির নিজস্ব ছোট সেট।
2. **টোকেন-বিধি অসঙ্গত:** `support-team`/`official-school` domains ও
   tenant-এ আটকায়, handle-এ (`support_team`) পাস করে।
   `school-student` tenant-এ আটকায় (যেকোনো সংরক্ষিত শব্দ টোকেন
   হলেই), domains-এ পাস করে।
3. **গাঁথা প্রতারণা-নাম সব পথে পাস করে:** `admin123`, `officialbd`,
   `adimn` (অক্ষর-বদল/transposition), `vvallet` (vv→w সদৃশ) — তিন
   পথেই অনুমোদিত, গুনে দেখা।
4. **প্রতিষ্ঠানের প্রদর্শন-নামে কোনো সংরক্ষিত-যাচাই নেই:**
   `TenantService`/creation শুধু দৈর্ঘ্য ও নিয়ন্ত্রণ-অক্ষর দেখে;
   "Official Support", "অফিসিয়াল সাপোর্ট" নামে প্রতিষ্ঠান খোলা
   যায়।
5. **খালি/নষ্ট তালিকা fail-open:** সব বিদ্যমান যাচাই তালিকার ওপর
   loop; তালিকা খালি হলে সব নাম পাস। ধাপের প্রান্তিক শর্ত
   ("খালি তালিকা অবস্থায় ব্যবস্থা যেন সব নাম ছেড়ে না দেয়")
   কোথাও রক্ষিত নয়।
6. **গতিশীল (ops-যোগ) তালিকা অসম্পূর্ণ:** domains-এ যোগ করা যায়,
   কিন্তু সরানো যায় না, শ্রেণি/প্রসঙ্গ নেই, সংঘর্ষ-খোঁজা শুধু সক্রিয়
   slug-এ (handle/প্রতিষ্ঠান-নামে নয়), সংস্করণ (version) নেই।
7. **প্রাপ্যতা-API-তে হার-সীমা নেই** মডিউল স্তরে; উত্তর `matched`
   শব্দ ফেরত দেয় — ops-যোগ করা (ব্র্যান্ড-সুরক্ষা) নামের ক্ষেত্রে
   তা লক্ষ্য ফাঁস করে।

যা ঠিক আছে ও রাখা হয়: confusable fold (adm1n, 0ps, rnain), এক-edit
সদৃশ, হাইফেন-টোকেন, infra-pattern (ns1), সংখ্যা-শুধু, punycode,
যোগ করলে বিদ্যমান নাম নীরবে বাতিল না করে সংঘর্ষ জানানো, বাংলা/ইংরেজি
ত্রুটি-বার্তা।

## সিদ্ধান্ত

### একটিমাত্র যৌথ সেবা, তিন প্রসঙ্গ

`reserved-names/` স্তর: `catalog.ts` (একমাত্র canonical তালিকা),
`check.ts` (স্বাভাবিক রূপ + মিল-বিধি), `errors.ts`, `types.ts`,
`service.ts` (`ReservedNamesService`), `memory-store.ts`,
`postgres-store.ts`, `routes.ts`, `index.ts`, `migrations/`, পরীক্ষা।
প্রসঙ্গ (context) তিনটি: `subdomain`, `handle`, `institution`।
একই canonical তালিকা ও একই মিল-ইঞ্জিন তিন প্রসঙ্গেই; শুধু আকার-বিধি
ও প্রতিষ্ঠান-নামের টোকেন-নীতি প্রসঙ্গভেদে আলাদা (নিচে কারণসহ)।

### তালিকা (catalog)

domains-এর ২১২টির পূর্ণ union, তার ওপর: `app` (tenant/identity-তে
ছিল, domains-এ ছিল না), বাদ-পড়া মডিউল-প্যানেল (admission,
attendance, audit, earning, exam, fees, freelance, jobs, language,
portfolio), সাধারণ প্রতিষ্ঠান-শব্দ (school, college, university,
madrasa, coaching, academy), ভূমিকা-শব্দ (owner, member, viewer,
manager, auditor, user, users), ব্যবস্থা-পথ (graphql, webhook(s),
callback(s), sitemap, robots, favicon, manifest, openapi, swagger,
healthz, readyz, metrics, cron, worker, queue, well-known)।
শ্রেণি ৭টি: systemPanels, infrastructure, authSecurity, money,
authority, roles, systemPaths। তালিকা কোডে, সংস্করণ-সংখ্যাসহ
(`CATALOG_VERSION`); DB-তে static তালিকা seed করা হয় না (drift-এর
উৎস), DB শুধু ops-যোগ গতিশীল নাম রাখে।

### মিল-বিধি (সব প্রসঙ্গে, ক্রম অনুযায়ী)

1. **স্বাভাবিক রূপ আগে:** NFKC (fullwidth ａｄｍｉｎ → admin), ছোট
   হাতের, Cyrillic/Greek সদৃশ-অক্ষর fold (аdmin → admin), leet fold
   (0→o, 1→l, 3→e, 4→a, 5→s, 7→t), `rn`→`m`, `vv`→`w`, বিভাজক
   (-, _, .) মুছে ফেলা। শূন্য-প্রস্থ/BiDi/নিয়ন্ত্রণ অক্ষর থাকলে:
   fold-রূপ সংরক্ষিত হলে রায় `reserved`, নইলে `invalid` — কখনোই
   নীরবে ছেঁটে বৈধ করা নয়।
2. **exact** মিল; **confusable** fold-মিল; **lookalike**:
   Damerau দূরত্ব ≤১ (transposition-সহ, তাই `adimn` আটকায়),
   শুধু ≥৪ অক্ষরের সংরক্ষিত নামে।
3. **critical টোকেন:** বিভাজক-ভাগে critical শব্দ (admin, official,
   support, security, login, verified, gov, government, bank,
   payment, billing, staff, moderator, root, system, main, auth,
   account, password, helpdesk, abuse, superadmin, ops) থাকলেই
   আটকায় — `support-team`, `support_team`, `school-admin`।
   যেকোনো সংরক্ষিত শব্দ টোকেন হলেই আটকানো (tenant-এর পুরোনো বিধি)
   বাতিল: `student-school`, `school-student` বৈধ প্রতিষ্ঠান-নাম
   হতে পারে; প্যানেল হলো `student.` নিজে, তা exact-এ আটকায়।
4. **গাঁথা critical:** critical শব্দ + শুধু সংখ্যা (`admin123`,
   `support24`), critical + প্রতারণা-প্রত্যয় (bd, team, desk, hub,
   online, center, centre, zone, care, help, official, verified),
   প্রতারণা-উপসর্গ (my, the, get, go, real, true) + critical,
   critical+critical। সাধারণ substring আটকানো হয় না:
   `badminton` (b-admin-ton), `supportive`, `administration` বৈধ
   থাকে — এগুলো অকারণে আটকানো ধাপের QA শর্তের বিরুদ্ধে।
   অবশিষ্ট ঝুঁকি সৎভাবে লেখা: `schooladmin` (বিভাজকহীন, অজানা
   উপসর্গ) পাস করে; `school-admin` আটকায়।
5. **pattern:** infra (`ns1`, `mail3`…), সংখ্যা-শুধু, `xn--` punycode
   (subdomain/handle প্রসঙ্গে)।

### আকার-বিধি প্রসঙ্গভেদে

- `subdomain`: ৩–৪০, `[a-z0-9-]`, শুরু/শেষে হাইফেন নয়, দ্বৈত
  হাইফেন নয় (বিদ্যমান এক-বিধি অপরিবর্তিত)।
- `handle`: ৩–৩০, `[a-z][a-z0-9_]` (identity-র বিদ্যমান বিধি)।
- `institution`: প্রদর্শন-নাম ১–১২০ অক্ষর, বাংলা/unicode বৈধ;
  আটকায় শুধু কর্তৃত্ব-প্রতারণা: critical/authority টোকেন
  (official, verified, gov, government, ministry, police, court,
  অফিসিয়াল, সরকারি, মন্ত্রণালয়, পুলিশ, আদালত, প্রশাসক, সহায়তা
  — টোকেন হিসেবে, fold-সহ), প্ল্যাটফর্ম-ব্র্যান্ড টোকেন
  (ukeea/learnova/polyglotos) যেকোনো জায়গায়, এবং `main` শুধু
  official/support/admin/verified-এর সঙ্গে যুক্ত হলে। `Main Street
  School`, `Supportive Learning Centre`, `সবুজ বিদ্যালয়` বৈধ।
  কারণ: প্রতিষ্ঠান-নাম বর্ণনামূলক; "Main"/"Support" সাধারণ শব্দ,
  পুরো তালিকা চাপালে বৈধ নাম অকারণে আটকায়।

সংরক্ষিত-যাচাই আকার-যাচাইয়ের **আগে** fold-রূপে চলে, যাতে
`0ps`/`ａｄｍｉｎ`/`аdmin` শুধু "invalid" নয়, সৎভাবে "reserved"
বলে; আকার ভুল কিন্তু সংরক্ষিত নয় হলে `invalid`।

### Fail-closed

তালিকার অখণ্ডতা নির্মাণের সময় যাচাই: মোট সংখ্যা ≥২০০ ও sentinel
নামগুলো (admin, ops, support, www, api, official, login, main)
উপস্থিত থাকতেই হবে। শর্ত না মিললে সেবা `unavailable` অবস্থায়:
প্রতিটি যাচাইয়ের রায় `unavailable` (কখনো `allowed` নয়),
`assertAllowed` 503 `RESERVED_LIST_UNAVAILABLE` ছোড়ে। খালি তালিকা
সব নাম ছেড়ে দেয় না — ধাপের প্রান্তিক শর্তের সরাসরি উত্তর।

### গতিশীল তালিকা (ops)

যোগ/সরানো: অভিনেতা + কারণ আবশ্যক, শ্রেণি ও প্রসঙ্গ-তালিকা
(খালি = সব প্রসঙ্গ), audit রেকর্ড, সংস্করণ বাড়ে। Static নাম
সরানো যায় না (ত্রুটি)। একই নাম আবার যোগ = idempotent
(`duplicate: true`, দ্বিতীয় audit নয়)। যোগের সময় বিদ্যমান নামের
সংঘর্ষ খোঁজা হয় injected `listExistingNames(context)` পোর্ট দিয়ে
তিন প্রসঙ্গেই; সংঘর্ষ জানানো হয়, বিদ্যমান নাম নীরবে বাতিল হয় না
(তালিকা বদলালে পুরোনো নামের কী হবে — এই সিদ্ধান্ত: থাকে, ops
পর্যালোচনা করে)। পোর্ট না থাকলে সংঘর্ষ-খোঁজা `not_checked` বলে
সৎভাবে জানানো হয়, খালি তালিকা বলে চালানো নয়।

### API ও পর্দার বার্তা

Framework-agnostic route table (tenant-এর `TenantRoute` আকার):
`POST /api/v1/reserved-names/check` (authenticated; body
`{context, name}`; অজানা ক্ষেত্র প্রত্যাখ্যান; অভিনেতা-ভিত্তিক
হার-সীমা, অতিরিক্ত হলে 429), `GET /api/v1/reserved-names`
(ops: `platform.audit.read`), `POST`/`DELETE
/api/v1/reserved-names/dynamic` (ops:
`platform.reserved_names.manage`; handler নিজে
`ctx.platformPermissions` পুনর্যাচাই করে, body-র দাবি কখনো নয়)।
**Public উত্তরে `matched`/`category` থাকে না** — শুধু
`{context, status, message:{en,bn}}`; কারণ-শ্রেণি অভ্যন্তরীণ
রায়ে থাকে। বার্তা দুই ভাষায় একই অর্থে: "This name is reserved or
too similar to a reserved name." / "এই নাম সংরক্ষিত, অথবা সংরক্ষিত
নামের খুব কাছাকাছি।" পর্দা (frontend) এই ধাপের disjoint সীমানার
বাইরে; পর্দার চুক্তি এই উত্তর-আকারই, মোবাইল/ভাষা যাচাই wiring-এর
পর সমন্বয়কের — এখানে পর্দা বানানো হয়েছে বলে দাবি নয়।

হার-সীমা সেবার ভেতরে অভিনেতা-ভিত্তিক জানালা (config থেকে, client
থেকে নয়); বহু-instance-এ এটি প্রতি-instance — সৎ সীমা, host-এর
IP/অ্যাকাউন্ট সীমা wiring-এ থাকবে।

### সংরক্ষণ

`migrations/0001_reserved_names.sql` (+down): শুধু গতিশীল নামের
টেবিল `tenant_reserved_names` (নাম PK, শ্রেণি CHECK, প্রসঙ্গ
TEXT[], যোগকারী/কারণ/সময়) ও audit টেবিল; RLS enable+force,
app-role-এর কোনো policy নয় (fail-closed, service connection-ই
পড়ে/লেখে — domains 0002-এর একই নীতি)। PostgreSQL store একই
পোর্টের; live DB এই workspace-এ নেই, recording fake দিয়ে যাচাই,
server-প্রমাণিত বলে দাবি নয়।

## সমন্বয়কের wiring তালিকা (এই ধাপে করা হয়নি)

1. `tenant/slug.ts` ও `identity/validation.ts`-এর নিজস্ব তালিকা
   সরিয়ে `ReservedNamesService.assertAllowed("subdomain"|"handle")`
   বসানো; `domains/reserved.js` একই সেবায় রূপান্তর।
2. প্রতিষ্ঠান তৈরি/নাম-বদলে `assertAllowed("institution", displayName)`।
3. route table mount + OpenAPI + PROGRESS হালনাগাদ; পর্দায় বার্তা।
4. `listExistingNames` পোর্টে আসল slug/handle/প্রতিষ্ঠান-নাম বাঁধা;
   PostgreSQL store boot-এ hydrate।
5. learning/developer/miniapps/site-builder/portfolio/creator-এর
   ছোট তালিকাগুলো একই catalog-এ আনা (তাদের প্রসঙ্গ আলাদা হতে পারে)।

## হুমকি-তালিকা (Security-র জন্য)

প্রশাসন/সহায়তার ভান (টোকেন, গাঁথা, leet, homoglyph, fullwidth,
শূন্য-প্রস্থ), ব্যবস্থা-পথের সংঘর্ষ (systemPaths), এক পথে আটকে
অন্য পথে ঢোকা (তিন প্রসঙ্গ এক ইঞ্জিন), তালিকা খালি/নষ্ট হলে
fail-open, প্রাপ্যতা-API দিয়ে enumeration (হার-সীমা) ও
ops-নাম ফাঁস (matched গোপন), ops-যোগে mass-assignment/অনুমতি
ভান, গতিশীল নামে SQL/আকার-ভাঙা ইনপুট, audit ছাড়া তালিকা বদল।
