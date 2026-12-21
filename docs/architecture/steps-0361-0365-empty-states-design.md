# ধাপ ৩৬১–৩৬৫: খালি অবস্থা — Architect নকশা

## উদ্দেশ্য
তথ্য না থাকলে প্রতিটি তালিকা-পর্দায় সৎ, সহায়ক ও পরের পদক্ষেপসহ
খালি অবস্থা; ভুয়া নমুনা তথ্য (নমুনা ছাত্র/নম্বর/পণ্য) দিয়ে ভরাট
কখনো নয়। খালি অবস্থা ব্যর্থতা নয়, সততার প্রমাণ।

## অবস্থার ছক (আলাদা, একটিকে আরেকটি বলে চালানো নিষেধ)
| অবস্থা | অর্থ | পরের পদক্ষেপ |
|---|---|---|
| `empty` | অনুমতি আছে, লোড হয়েছে, সত্যিই কিছু নেই | আসল গন্তব্যে যাওয়া |
| `filtered_empty` | ছাঁকনিতে ফল শূন্য | ছাঁকনি মোছা |
| `blocked` | নির্ভরশীল সেবা/বৈশিষ্ট্য পাওয়া যাচ্ছে না | ড্যাশবোর্ড |
| `error` | লোড ব্যর্থ — খালি নয় | আবার চেষ্টা (+requestId) |
| `no_permission` | দেখার অনুমতি নেই | প্রশাসকের সঙ্গে যোগাযোগ |
| `loading` | এখনো আনা হচ্ছে — খালি দাবি নয় | নেই (aria-busy) |
| `ready` | আসল তথ্য আছে | খালি-পর্দা দেখানোই হবে না |

শ্রেণিবিন্যাসের ক্রম (service): error → blocked → no_permission →
loading → ready → filtered_empty/empty। এই ক্রমই সততার নিয়ম:
ত্রুটি বা বাধা কখনো খালি বলে দেখানো যাবে না।

## প্রসঙ্গ (context)
`course_list`, `mistake_notebook`, `results`, `dashboard_card`,
`shop_list`, `generic_list` — প্রতিটির empty + filtered_empty
টেমপ্লেট; blocked/error/no_permission/loading প্রসঙ্গ-নিরপেক্ষ
সাধারণ টেমপ্লেট (অস্তিত্ব ফাঁস রোধে)। অজানা প্রসঙ্গ generic-এ
ফিরে যায়, ইনপুট ফেরত পাঠানো হয় না।

## তথ্য মডেল
- কোড রেজিস্ট্রি (`registry.js`, EmptyStateRegistry) মূল উৎস;
  `empty_state_templates` + `empty_state_translations` তার আয়না।
- প্রতিটি টেমপ্লেটে bn+en দুটোই বাধ্যতামূলক; পুরনো এক-ভাষার
  সারি `localeFallback: true` চিহ্নসহ, কখনো ফাঁকা নয়।
- বার্তায় কারণ + পরের কাজ; কপিতে সংখ্যা নিষেধ (সংখ্যা মানেই
  সাজানো গণনা বলে ভুল বোঝার ঝুঁকি), demo/sample/নমুনা শব্দ নিষেধ।
- nextAction: `navigate`/`clear_filter` (শুধু অভ্যন্তরীণ পথ,
  scheme/protocol-relative/traversal নিষেধ), `retry`, `none`।
  ভুয়া সাফল্যের বোতাম নেই।
- tenant override: `tenantId`-সহ টেমপ্লেট শুধু ওই tenant-এর
  actor দেখে; অন্য tenant প্ল্যাটফর্ম টেমপ্লেটই পায় — override-এর
  অস্তিত্বও ফাঁস হয় না। DB-তে RLS (FORCE) একই নিয়মে।
- payload সবসময় `items: []`, `demoData: false`।

## API চুক্তি (factory, এখনো wired নয়)
- `GET /api/ui/empty-states/{context}` — সাইন-ইন করা যেকোনো ভূমিকা।
  অনুমতি/গণনা/লোড-ফল সার্ভারের যাচাই করা `facts` থেকে; query-র
  role/tenantId/itemCount উপেক্ষা করা হয় (client ভুয়া খালি/ভরা
  দাবি করতে পারবে না)।
- `GET /api/admin/empty-states/templates` — শুধু platform_admin;
  গণনা ও scope, কাঁচা tenant id নয়।
- লেখার কোনো route নেই; টেমপ্লেট শুধু host-side registration-এ,
  validationসহ। ত্রুটি: 401/403/400/404/405, bn+en বার্তাসহ।

## পর্দা (EmptyState screen model)
সার্ভার যা পাঠায় ঠিক তাই; রঙ-নির্ভর নয়, পাঠ্য লেবেলসহ;
error-এ role=alert/aria-live=assertive, বাকিতে status/polite;
loading-এ aria-busy, ভুয়া সারি নেই; আইকন decorative (aria-hidden);
স্পর্শ-লক্ষ্য ≥৪৪px; মোবাইলে wrap + display-cap, পুরো লেখা পাওয়া যায়।
`HonestPlaceholder`: সংযুক্ত-নয় কার্ড সৎভাবে তা-ই বলে, ডেমো সংখ্যা নয়।

## প্রান্তিক অবস্থা
ছাঁকনিতে শূন্য ≠ কখনো-ছিল-না; অনুমতিহীন উত্তরে তথ্য আছে কিনা
বোঝা যায় না (byte-identical); ত্রুটিকে খালি চালানো অসম্ভব
(ক্রমে error সবার আগে); অনুবাদহীন বার্তা fallback-চিহ্নসহ;
ভুল facts/অননুমোদিত actor বাতিল।

## সৎ সীমা
গ্রাহক ০, আয় ০, pilot ০। Migration live PostgreSQL-এ চলেনি;
route factory shared wiring-এ যুক্ত হয়নি — Coordinator-এর কাজ।
কোড-স্তরে প্রমাণিত, live দাবি নয়।

## Wiring অবস্থা (merge)

Shared wiring হয়েছে (`wiring-steps-0341-0365.js`, merge QA
`docs/qa/steps-0341-0365-merge-qa.md`): context route সাইন-ইন
ভূমিকায় template দেয় (`listFacts:false` সৎ ঘোষণা — তালিকা
আবার গণনা করা হয় না), admin catalog শুধু platform_admin।
আসল PostgreSQL migration/RLS প্রমাণিত নয়।
