# Migration Apply Proof Plan — packages/db

তারিখ: ২০২৬-১২-২০ (Wave 10, Dev 3)। Scope: শুধু `packages/db/` + এই ফাইল।
`apps/api`-র migration ফাইল পড়া হয়েছে, বদলানো হয়নি।

## সৎ অবস্থা (আগে এটা)

**এই workspace-এ কোনো live PostgreSQL নেই, তাই আসল server-এ apply
প্রমাণিত হয়নি।** যাচাই করে যা পাওয়া গেছে:

- `psql` / `postgres` / `initdb` / `docker` / `podman` — কোনো binary-ই নেই।
- `pg` driver install করা নেই (`import("pg")` → `ERR_MODULE_NOT_FOUND`)।
- 5432/5433 port-এ কোনো listener নেই।
- পরিবেশে থাকা কোনো `DATABASE_URL`-এর উৎস যাচাই করা যায়নি বলে সেটাতে
  connect-ও করা হয়নি — অজানা DB-তে migration চালানো যাবে না।

অর্থাৎ নিচের "প্রমাণিত" অংশটা recording fake pool-এর statement-level
প্রমাণ + আসল ফাইল load করে যাচাই। Server সত্যিই SQL গ্রহণ করে কিনা,
RLS policy কাজ করে কিনা, `CREATE EXTENSION` permission আছে কিনা — এগুলো
এখনো **অপ্রমাণিত**, আর সেগুলোর জন্যই এই plan-এর Phase 2।

## Inventory (গোনা, অনুমান না)

- 39টি module-এর মধ্যে **33টির** `migrations/` আছে; 6টির নেই
  (`ai`, `community`, `developer`, `earning`, `identity`, `tenant`) —
  এগুলো `packages/db`-র scope-এর বাইরে, কিন্তু apply proof-এর আগে
  এদের schema কোথা থেকে আসবে সেটা ঠিক করতে হবে।
- 33টি up + 33টি down ফাইল, **সবগুলোই `0001_*`** (মোট 5,655 line up SQL)।
- Static গণনা: 224 `CREATE TABLE`, 257 `CREATE INDEX`, 67 `CREATE POLICY`,
  13 function, 12 trigger, 12 `INSERT`, 1 `CREATE EXTENSION`
  (`booking`: `btree_gist`)। সতর্কতা: `institution` ও `learning`-এ
  DO-block loop দিয়ে RLS/policy বসে, তাই catalog-এ আসল সংখ্যা static
  গণনার চেয়ে বেশি হতে পারে — Phase 2-তে মেপে record করতে হবে, static
  সংখ্যাকে assertion বানানো যাবে না।
- Cross-module `REFERENCES` static scan-এ পাওয়া যায়নি (FK সব নিজের
  module-এর ভেতরে), তাই module apply-র ক্রম FK-র কারণে বাধ্য নয় —
  তবু Phase 2-তে এটা server-এই প্রমাণ হবে, scan-এ না।

## পাওয়া বাধা ও fix (এই wave-এ, `packages/db`-র ভেতরে)

| # | বাধা | প্রমাণ (fix-এর আগে) | Fix |
|---|------|----------------------|-----|
| 1 | সব 33 up ফাইলে header comment-এর **পরে** `BEGIN; … COMMIT;`, কিন্তু `stripTransactionWrapper` offset 0-তে `BEGIN;` খুঁজত — একটাও strip হতো না। আসল server-এ ফাইলের নিজের `COMMIT;` DDL commit করে দিত tracking-row insert-এর **আগে**; মাঝখানে crash হলে DDL applied কিন্তু tracking row নেই, rerun ভাঙত। | আসল ফাইলে চালিয়ে: up strip 0/33, down strip 6/33 | Comment/blank trivia পেরিয়ে outermost `BEGIN;`/`COMMIT;` strip; function body-র ভেতরের `BEGIN` ছোঁয়া হয় না |
| 2 | সব module-ই `0001_*`, একটাই shared `schema_migrations`। Scope ছাড়া দ্বিতীয় module-এর run প্রথমটার row-কে `unknown-applied` ধরে block করত — 33 module এক DB-তে apply করাই অসম্ভব ছিল। | Fake pool-এ `admission` applied, তারপর `ads` → `MIGRATION_BLOCKED unknown-applied 0001_admission` | `--scope <module>` / `{ scope }`: row stored হয় `<module>/0001_x` হিসেবে; অন্য scope-এর row blocker নয়; scope-এর ভেতরে drift/unknown এখনো block করে; unscoped run scoped DB-তে block হয় (trample ঠেকাতে) |
| 3 | Blocked run-ও আগে tracking table তৈরি করে তারপর `mutated:false` বলত — মিথ্যা report। | Code order: `TRACKING_DDL` → plan → blocker check | Lock → read → plan → blocker হলে কোনো DDL ছাড়াই throw; tracking table তৈরি হয় শুধু pending থাকলে, report-এ `trackingTableCreated` |
| 4 | Rollback আগে plan করে পরে lock নিত — মাঝখানে অন্য runner apply করলে target stale হয়ে যেত। Down ফাইলে `DROP INDEX CONCURRENTLY` থাকলে মাঝ-rollback-এ ভাঙত। | Code order | Real rollback lock-first, তারপর read/plan; non-transactional down আগেই blocker; report-এ `requestedSteps`/`availableToRollback` |

## এখন যা প্রমাণিত (fake pool, statement-level)

`packages/db`: **20/20 test pass** (`node --test tests/*.test.js`; আগে 14,
নতুন `tests/apply-proof.test.js`-এ 6)। তার মধ্যে আসল repo inventory test:
33 module-এর সব up/down ফাইল load হয়, সব wrapper strip হয়, সব scoped
apply হয় এক shared tracking table-এ, দ্বিতীয় pass সব `up-to-date`,
সব scoped rollback-এ tracking খালি হয়, আর কোনো ফাইল নিজের
`BEGIN;`/`COMMIT;` নিয়ে DB-র দিকে যায় না। Dry-run read-only
(SELECT ছাড়া কিছু না), drift/lock/non-transactional blocker, failure-এ
rollback+stop — আগের test গুলোতেই ছিল, এখনো pass।

CLI হাতে যাচাই: `--offline --scope wallet` → `appliedState:"unknown"`,
`mutated:false`, exit 0; `DATABASE_URL` ছাড়া `--dry-run` →
`DB_CONFIG_MISSING`, exit 1 (fake success নেই)।

## Phase 2 — আসল PostgreSQL-এ proof (server পেলেই, এই ক্রমে)

শর্ত: ফেলে-দেওয়া যায় এমন disposable DB (নিজের `initdb` cluster বা
container), production/অজানা DB কখনোই নয়। `pg` driver লাগবে
(`packages/db` zero-dependency; driver inject বা install — সিদ্ধান্ত
parent-এর, এই wave-এ install করা হয়নি)। প্রতিটি ধাপের JSON report
সংরক্ষণ করতে হবে; কোনো ধাপ fail করলে থামতে হবে, পরের ধাপে যাওয়া যাবে না।

1. **Dry-run আগে, সব module:** প্রতিটির জন্য
   `node packages/db/src/cli.js --dir apps/api/src/modules/<m>/migrations --scope <m> --dry-run`
   → exit 0, `mutated:false`, `wouldApply:["0001_<m>"]`, আর DB-তে
   `schema_migrations` তৈরি **হয়নি** বলে catalog-এ যাচাই।
2. **Apply, সব module:** একই command `--dry-run` ছাড়া → প্রতিটি
   `status:"applied"`; শেষে `SELECT count(*) FROM schema_migrations` = 33,
   প্রতিটি id `<module>/0001_*` আকারের।
3. **Catalog মাপা:** `information_schema`/`pg_catalog` থেকে table, index,
   policy, RLS-enabled table, function, trigger, extension-এর আসল সংখ্যা
   record করা (static 224 table + `schema_migrations`; RLS/policy DO-loop-এর
   কারণে মেপে নিতে হবে)। `btree_gist` extension সত্যিই আছে কিনা —
   এটা permission-এর প্রশ্ন, managed PG-তে (Aiven/Render) আলাদা করে দেখতে হবে।
4. **Idempotent rerun:** সব module আবার apply → সব `up-to-date`,
   `appliedNow:[]`, catalog সংখ্যা অপরিবর্তিত, seed `INSERT` দ্বিগুণ হয়নি।
5. **Failure injection (copy-তে, আসল ফাইলে নয়):** মাঝখানে ভাঙা SQL-ওয়ালা
   অস্থায়ী migration → run থামে, ওই migration-এর DDL-ও নেই tracking row-ও
   নেই (atomicity-র আসল প্রমাণ এটাই), আগেরগুলো থাকে, lock ছাড়া পায়।
6. **Drift:** applied ফাইলের copy বদলে চালানো → `checksum-drift` blocker,
   কিছুই apply হয় না, tracking table-ও নতুন করে তৈরি হয় না।
7. **Concurrent runner:** দুটো apply একসঙ্গে → একটা lock পায়, অন্যটা
   `MIGRATION_LOCKED`; শেষ অবস্থা একবার apply-র সমান।
8. **Rollback + reapply:** এক module `--rollback 1 --scope <m>` (আগে
   `--dry-run` দিয়ে `wouldRollback` দেখে) → ওই module-এর table গেছে,
   অন্য 32 module অক্ষত, tracking row গেছে; তারপর reapply → `applied`,
   seed data ঠিক একবারই আছে।
9. **Non-transactional পথ:** অস্থায়ী dir-এ
   `-- main:transactional=false` + `CREATE INDEX CONCURRENTLY` → সত্যিই
   চলে কিনা। জানা ঝুঁকি: `execSql` পুরো ফাইল এক simple-query-তে পাঠায়,
   multi-statement simple query implicit transaction-এ চলে বলে
   `CONCURRENTLY` তবু fail করতে পারে — fail করলে statement-splitter লাগবে,
   সেটা তখনকার কাজ, এখন দাবি করা হচ্ছে না যে এটা চলে।
10. **RLS smoke:** এক tenant table-এ `withTenant` দিয়ে row বসিয়ে অন্য
    tenant হিসেবে পড়া → দেখা যাবে না। (Policy ঠিক আছে কিনা এটা ছাড়া
    প্রমাণ হয় না; migration apply হওয়া মানেই RLS কাজ করা নয়।)
11. **Version/পরিবেশ:** যে PG version-এ production চলবে ঠিক সেটাতেই
    (managed হলে সেই provider-এর disposable DB-তে) একবার পুরো 1–8;
    `search_path` default `public` ধরে নেওয়া হয়েছে — অন্য schema হলে
    tracking table-এর `public.` যাচাই আর unqualified DDL মিলবে না, সেটা
    আলাদা সিদ্ধান্ত।

Acceptance: 1–8 ও 10-এর report + catalog সংখ্যা হাতে থাকলে তবেই
"migration apply প্রমাণিত" বলা যাবে। তার আগে সঠিক বাক্য হলো:
**runner statement-level-এ প্রমাণিত, server-এ অপ্রমাণিত।**

## জানা সীমা (fix করা হয়নি, লুকানোও হয়নি)

- Down SQL-এর checksum track হয় না — apply-র পরে down ফাইল বদলালে
  ধরা পড়বে না।
- Rollback-এর ক্রম file order, `applied_at` order নয় (scope-এর ভেতরে
  সাধারণত একই, কিন্তু প্রমাণিত নয়)।
- `CREATE INDEX CONCURRENTLY`-জাতীয় non-transactional ফাইল multi-statement
  হলে implicit transaction-এ আটকাতে পারে (Phase 2 ধাপ 9)।
- Tracking table `public` schema ধরে নেয়; custom `search_path` অসমর্থিত।
- 6 module-এর (`ai` ইত্যাদি) migration-ই নেই — তাদের schema-র উৎস
  এই plan-এর বাইরে সিদ্ধান্ত।
