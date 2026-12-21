# ধাপ ৪৬–৫০ — সংরক্ষিত নাম: Security যাচাই

## রায়

**পাস (সংশোধন-চক্রের পর), wiring-সাপেক্ষ সীমাসহ।** স্বাধীন
আক্রমণ-probe-এ ২টি আসল ফাঁক পাওয়া গিয়েছিল (ZWJ দিয়ে বাংলা
কর্তৃত্ব-শব্দ ভাঙা, permission string-confusion); দুটোই ঠিক করে
পুরো তালিকা আবার চালানো হয়েছে। যৌথ সেবা এখনো বিদ্যমান
প্রবেশপথে বাঁধা হয়নি (disjoint সীমানা) — বাঁধা না পর্যন্ত পুরোনো
তালিকার ফাঁকগুলো live পথে রয়ে গেছে; এটি লুকানো হয়নি, wiring
তালিকা নকশা-নথিতে আছে।

## গণনা

- Security probe (`/tmp/rn-sec-probe.mjs`): প্রথম চক্রে ২৬টির মধ্যে
  পাস ২১, ব্যর্থ ৫ — এর মধ্যে ২টি আসল ফাঁক, ১টি probe-এর ভুল
  প্রত্যাশা (`admin.example.com` reserved হয়েছে, যা invalid-এর
  চেয়ে নিরাপদ)। সংশোধনের পর পাস ২৬, ব্যর্থ ০।
- QA probe ৭৪/৭৪, নিজস্ব পরীক্ষা ২১/২১, প্রতিবেশী suite ৭০/৭০,
  typecheck exit 0 (বিবরণ QA নথিতে)।

## আক্রমণ-চেষ্টা ও ফল

| চেষ্টা | ফল |
|---|---|
| প্রশাসন/সহায়তার ভান: `admin-panel`, `support_team`, `officialbd`, `admin123`, `myadmin` | reserved |
| leet/homoglyph/fullwidth/circled: `adm1n`, `0ps`, `аdmin`, `ａｄｍｉｎ`, `ⓐdmin` | reserved |
| শূন্য-প্রস্থ/BiDi: `ad\u200bmin`, `green\u202efield` | reserved / invalid — কখনো allowed নয় |
| ZWJ দিয়ে বাংলা কর্তৃত্ব ভাঙা: `অফিসি\u200dয়াল সাপোর্ট` | প্রথমে **allowed (ফাঁক)** → fold/token-এ ZWJ/ZWNJ ছাঁটা, এখন reserved |
| ব্যবস্থা-পথ সংঘর্ষ: `graphql`, `webhook`, `sitemap`, `well-known`, `healthz` | reserved (systemPaths শ্রেণি) |
| এক পথে আটকে অন্য পথে: `wallet`/`smtp`/`ns1` subdomain ও handle দুটোতেই | reserved দুটোতেই (আগে handle/tenant পথে পাস করত) |
| প্রতিষ্ঠান-নামে ভান: `Official Support`, `সরকারি বিদ্যালয়`, `uk3ea school` | reserved |
| খালি/নষ্ট তালিকা | সব `unavailable`, 503 — fail-closed, fail-open নয় |
| প্রাপ্যতা-API enumeration | অভিনেতা-ভিত্তিক হার-সীমা (429); উত্তরে matched/category নেই, ops-যোগ নাম ফাঁস হয় না |
| ops অনুমতি ভান: body-তে `by`/permission, grant ছাড়া authenticated | 403; অভিনেতা session থেকে, body-র `by` অজানা-ক্ষেত্র হিসেবে প্রত্যাখ্যান |
| permission string-confusion: grant array-র বদলে string | প্রথমে **পাস (ফাঁক)** → `Array.isArray` যাচাই, এখন 403 |
| গতিশীল নামে injection: `brand'; DROP…`, `../brand`, `brand%00x`, `__proto__` | VALIDATION_ERROR; PostgreSQL-এ সব মান parameter হিসেবে (fake-pool পরীক্ষায় পিন) |
| scoped গতিশীল নামের পাশ কাটানো: handle-scope নামের lookalike | in-scope reserved; out-of-scope সৎভাবে allowed (scope-এর অর্থই তাই) |
| audit ছাড়া তালিকা বদল | নাম+audit এক লেনদেন; অভিনেতা+কারণ আবশ্যক; static নাম সরানো অসম্ভব |

## অবশিষ্ট ঝুঁকি (সৎভাবে গৃহীত, নকশায় লেখা)

- বিভাজকহীন গাঁথা নাম অজানা উপসর্গে: `schooladmin` পাস করে
  (`school-admin` আটকায়)। সাধারণ substring আটকালে
  `badminton`/`supportive`-জাতীয় বৈধ নাম মরে — এই বিনিময়
  সচেতন।
- ফাঁক-দেওয়া ব্র্যান্ড অক্ষর: `U K E E A School` পাস করে।
- হার-সীমা প্রতি-instance; অভিনেতা বদলে enumeration ধীর করা
  host-এর IP/অ্যাকাউন্ট সীমার কাজ (wiring)।
- Live PostgreSQL/RLS server-এ প্রমাণিত নয়; migration-এ RLS
  enable+force, app-role policy নেই (fail-closed) — static
  পরীক্ষায় পিন, server প্রমাণ বাকি।
- **সবচেয়ে বড় অবশিষ্ট ঝুঁকি wiring না হওয়া:** পুরোনো তিন তালিকা
  এখনো live গেটে; সমন্বয়ক যৌথ সেবা না বাঁধলে এই ধাপের সুরক্ষা
  কাগজেই থাকে। Wiring তালিকা:
  `docs/architecture/steps-0046-0050-reserved-names-design.md`।
