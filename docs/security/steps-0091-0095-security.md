# ধাপ ৯১–৯৫ — ওয়ালেট খতিয়ান: Security যাচাই

## আক্রমণ-চেষ্টা ও ফল (সব পরীক্ষায় গোনা)
| চেষ্টা | ফল |
|---|---|
| ফেরত পাওয়া statement/history row বদলে ব্যালেন্স বাড়ানো | হয় না — copy; ব্যালেন্স অপরিবর্তিত |
| ফেরত পাওয়া transaction/entry বদলানো | frozen, TypeError |
| মালিক নিজে নিজের লেনদেন reversal করা | ৪০৩ `FORBIDDEN` (ops-only) |
| অন্য tenant-এর লেনদেন reversal / অন্যের ইতিহাস দেখা | ৪০৪, অস্তিত্ব ফাঁস নয় |
| একই মূল দুইবার reversal (নতুন key) | প্রত্যাখ্যান `LEDGER_REVERSAL_NOT_ALLOWED` |
| একই key ভিন্ন কারণে | `IDEMPOTENCY_CONFLICT` |
| Reversal-এর reversal | প্রত্যাখ্যান |
| সমান্তরাল দুই ops reversal | ঠিক একটি বসে, একটি প্রত্যাখ্যান |
| খরচ-হওয়া অর্থ reversal করে ঋণাত্মক ব্যালেন্স | প্রত্যাখ্যান, কোনো নথি লেখা হয়নি |
| কারণ ছাড়া/ছোট key দিয়ে reversal | যাচাই ব্যর্থ, কিছুই লেখা হয়নি |
| Body-তে actor বদলে ops সাজা (route) | উপেক্ষিত, সেশন actor-ই সত্য (৪০৩) |
| ভারসাম্যহীন/বহু-মুদ্রা/duplicate/ভুয়া-account leg | প্রত্যাখ্যান, অর্ধেক নথি নয় |
| শূন্য/ঋণাত্মক/ভগ্নাংশ/অনিরাপদ/overflow অঙ্ক | প্রত্যাখ্যান |
| Points bucket-এ অর্থ / অর্থ bucket-এ PTS | `CURRENCY_MISMATCH` |
| ইতিহাস থেকে hash/key/provider-ref/প্রতিপক্ষ wallet ফাঁস | নেই (serialized যাচাই) |
| Tampered নথি: ভারসাম্যহীন / মাঝপথে ঋণাত্মক / ভুয়া reversal-সংযোগ | integrity check ধরে (`LEDGER_UNBALANCED`/`BALANCE_MISMATCH`) |
| PostgreSQL adapter-এ ভারসাম্যহীন/সংযোগহীন reversal ঢোকানো | SQL-এর আগেই প্রত্যাখ্যান (০ query) |
| প্রোভাইডার ছাড়া ব্যালেন্স/ইতিহাস বানানো | নয় — pending, খালি, ০ |

## অবশিষ্ট ঝুঁকি (সৎ)
- Migration 0005 জীবন্ত PostgreSQL-এ চলেনি: deferred balanced
  trigger, composite FK ও এক-reversal unique index স্থির পাঠে
  যাচাই করা মাত্র। প্রয়োগের আগে Coordinator-কে আসল PG-তে
  চালাতে হবে; ততদিন DB-স্তরের এই বাধাগুলো দাবি করা যাবে না,
  service স্তরের বাধাগুলোই প্রমাণিত।
- নতুন দুটি route shared wiring/OpenAPI-তে বসেনি — live পর্দা থেকে
  ইতিহাস/reversal এখনো পৌঁছানো যায় না (Coordinator অনুসরণীয়)।
- In-memory store host-এর হাতে: store object সরাসরি বদলানো host
  কোডের ক্ষমতা; integrity check তা ধরে, কিন্তু প্রতিরোধের আসল
  স্তর PostgreSQL append-only trigger + RLS।
- Reversal resource status (topup/escrow/payout) বদলায় না —
  ops ভুল করে শুধু reversal করলে status ও খতিয়ান অমিল থাকতে
  পারে; মিলান ops প্রক্রিয়ার দায়িত্ব, নকশায় স্পষ্ট লেখা।
- আসল লাইসেন্সধারী প্রোভাইডার নেই: কোনো আসল অর্থ চলাচল প্রমাণিত
  নয়, test double দিয়েই খতিয়ান-নিয়ম প্রমাণিত।

## রায়
এই বিষয়ের সীমানায় Security পাস: নথি বদল, অন্যের হিসাবে লেখা/
দেখা, দ্বৈত সংশোধনী, ঋণাত্মক/ভগ্নাংশ অঙ্ক, tenant সীমানা ও
তথ্য-ফাঁসের সব গোনা চেষ্টা আটকানো। Wiring/migration-প্রয়োগ/
জীবন্ত PG/প্রোভাইডার প্রমাণ বাকি — তা ছাড়া "live সম্পন্ন" দাবি নয়।
