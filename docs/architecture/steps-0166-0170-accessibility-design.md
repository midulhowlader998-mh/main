# ধাপ ১৬৬–১৭০ — অ্যাক্সেসিবিলিটি ভিত্তি: Architect নকশা

## প্রোব-প্রমাণ (নকশার আগে মাপা)
- `design/accessibility` মডিউল নেই; `accessibility_checks`,
  `design_tokens`, `admin/accessibility` উল্লেখ কোডে **০**।
- `packages/design`-এ ছোট ভিত্তি আছে: টোকেন (Light/Dark/Paper),
  WCAG AA বৈপরীত্য গণিত, `auditTheme` (৬ জোড়া রঙ + ৪৪px +
  body ১৬px), উপাদান-অবস্থা/aria-label QA। কিন্তু ফোকাস-আচরণ,
  নাম-ভূমিকা ঘোষণা, সংলাপের ফোকাস-ফেরত, গতি-কমানো, রঙ-ছাড়া
  অবস্থা, ছবির বিকল্প-লেখা, ত্রুটি-ঘোষণা, পরীক্ষার রেকর্ড ও
  admin রিপোর্ট — কোনোটিই নেই। এই মডিউল সেই ফাঁক পূরণ করে;
  টোকেনের আকার `packages/design`-এর সঙ্গে মিলিয়ে রাখা, কিন্তু
  disjoint থাকতে shared ফাইল ছোঁয়া হয়নি — Coordinator বাঁধবে।
- `apps/web`-এ skip-link, `:focus-visible`, reduced-motion CSS
  আছে (এক পর্দার), কিন্তু সব পর্দায় বাধ্যতামূলক নিয়ম/পরীক্ষা নেই।

## সীমানা
- মডিউল: `apps/api/src/modules/design/accessibility/`
  (স্পেসিফিকেশনের `design/accessibility`)।
  টেবিল: `accessibility_checks`, `design_tokens`।
- পথ: `GET /api/admin/accessibility/report` (শুধু পড়া)।
  Write পথ নেই: উপাদান/পর্দা নিবন্ধন ও পরীক্ষা চালানো host-only,
  যাতে ভুয়া "পাস" রেকর্ড API দিয়ে বসানো না যায়।
- পর্দা: সব পর্দা, ফর্ম, বোতাম, সংলাপ-বাক্স, তালিকা, নেভিগেশন —
  `screen.js` মডেল (skip-link, landmark, ফোকাস-ক্রম, live-region)।
- বাইরে: শুধু রঙ দিয়ে অবস্থা, বিকল্প-লেখা ছাড়া ছবি, কীবোর্ডে
  পৌঁছানো যায় না এমন বোতাম, অদৃশ্য বোতাম, লুকানো লেবেলে
  অন্য নির্দেশ।

## তথ্যের আকার
- উপাদান-স্পেসিফিকেশন (host নিবন্ধন): `id, kind, role, native,
  name{bn,en}, visibleText{bn,en}, keyboard{reachable,operable,
  tabindex}, focusVisible{outlineWidthPx,color,background},
  touchTarget{widthPx,heightPx,spacingPx}, status{colorOnly,
  text,icon}, image{decorative,alt{bn,en}}, motion{animationMs,
  respectsReducedMotion}, dialog{focusTrap,escapeCloses,
  focusReturn}, field{error,liveRegion,describedBy}, visible,
  ariaHidden, labelWrap`।
- `accessibility_checks(id, tenant_id, screen_id, component_id,
  rule_code, severity, status pass|fail, detail, checked_by,
  checked_at)` — প্রতিটি নিয়ম-পরীক্ষার রেকর্ড।
- `design_tokens(tenant_id, theme, token_path, token_value,
  updated_at, PK(tenant_id,theme,token_path))` — ভাড়াটের টোকেন
  প্রতিচ্ছবি; বৈপরীত্য যাচাই সার্ভারেই হয়, পর্দার মান সত্য নয়।

## অপরিবর্তনীয় নিয়ম
1. প্রতিটি কাজ কীবোর্ড দিয়েই শেষ করা যায়: reachable + operable,
   `tabindex > 0` নয়, click-only নয়।
2. অবস্থা রঙের পাশাপাশি লেখা বা চিহ্ন দিয়েও বোঝানো হয়।
3. ফোকাস হারিয়ে যায় না: দৃশ্যমান ফোকাস-চিহ্ন (≥২px, বৈপরীত্য
   ≥৩:১), সংলাপে ফোকাস ভেতরে থাকে কিন্তু Escape-এ বের হওয়া
   যায়, বন্ধ হলে আগের জায়গায় ফেরে।
4. প্রতিটি উপাদানের নাম ও ভূমিকা দুই ভাষায় (bn+en); দৃশ্যমান
   লেবেল অ্যাক্সেসযোগ্য নামের ভেতরে থাকে (label-in-name) —
   লুকানো লেবেলে অন্য নির্দেশ বসানো যায় না। নামে bidi/control
   অক্ষর নিষিদ্ধ।
5. রঙের বৈপরীত্য WCAG AA: সাধারণ লেখা ≥৪.৫:১, বড় লেখা/ফোকাস
   ≥৩:১ — সতর্কবার্তার রঙও; বৈপরীত্য কমিয়ে সতর্কতা লুকানো নয়।
6. ছোঁয়ার লক্ষ্য ≥৪৪×৪৪px, পাশের লক্ষ্য থেকে ফাঁক ≥৮px
   (ছোট পর্দায় গায়ে-গায়ে নয়)।
7. গতি কমানোর পছন্দ মানা হয়: animation থাকলে
   `prefers-reduced-motion`-এ বন্ধ/কমানো বাধ্যতামূলক।
8. ছবির বিকল্প-লেখা bn+en, অথবা সাজসজ্জা হলে স্পষ্ট
   `decorative` (খালি alt)। ত্রুটি বার্তা live-region/describedBy
   দিয়ে পর্দা-পাঠকে পৌঁছায়। অদৃশ্য/aria-hidden কিন্তু
   focusable উপাদান নিষিদ্ধ।
9. কোনো পর্দা নিবন্ধিত না থাকলে রিপোর্ট সৎভাবে `no_data`,
   কখনো ভুয়া "সব পাস" নয়।

## ভূমিকা
- সব সদস্য (কীবোর্ড/পর্দা-পাঠকসহ): নিয়ম মেনে বানানো পর্দা ব্যবহার।
- Developer/host: উপাদান নিবন্ধন, পরীক্ষা চালানো (host-only)।
- QA: সহায়ক প্রযুক্তিতে যাচাই; রিপোর্টের গণনা মেলায়।
- platform_admin: সব ভাড়াটের রিপোর্ট; tenant_admin: শুধু নিজের
  ভাড়াটের; member 403, actor ছাড়া 401। ভাড়াটে পরিচয় session
  actor থেকে, query থেকে কখনো নয়।

## প্রান্তিক অবস্থা (ধাপ ১৬৯)
সংলাপে ফোকাস আটকে বের হতে না পারা, বাংলা লেবেল লম্বা হয়ে
বোতাম ভাঙা (wrap বাধ্যতামূলক, ছাঁটাই নয়), ত্রুটি পর্দা-পাঠকে
না পৌঁছানো, ছোট পর্দায় লক্ষ্য গায়ে-গায়ে, গতি-কমানো উপেক্ষা।

## হুমকি (ধাপ ১৭০)
লুকানো লেবেলে অন্য নির্দেশ (label-in-name + bidi নিষেধ),
ফোকাস আটকে রাখা (Escape বাধ্যতামূলক), অদৃশ্য বোতামে ভুল কাজ,
বৈপরীত্য কমিয়ে সতর্কবার্তা লুকানো, ভুয়া পাস রেকর্ড বসানো
(write পথ নেই), অন্য ভাড়াটের রিপোর্ট পড়া, রিপোর্টে গোপন
তথ্য/অস্যানিটাইজড লেবেল ফাঁস।

## সৎ সীমা
জীবন্ত PostgreSQL, shared wiring/OpenAPI/PROGRESS, আসল পর্দায়
বাঁধা ও সহায়ক-প্রযুক্তির (আসল পর্দা-পাঠক) যাচাই Coordinator/
QA-র — এখানে নিয়ম-ইঞ্জিন ও মডেল প্রমাণিত, live দাবি নয়।
গ্রাহক ০, আয় ০, পাইলট ০।
