# language-learning (ধাপ ৩১১–৩১৫)

ভাষা শেখার পথ: একক → পাঠ ক্রম, ক্রমিক তালা, প্রমাণ-ভিত্তিক সম্পন্ন,
উচ্চারণ-চেষ্টা, শব্দ অনুশীলন ও সৎ ‘জানি না’ খোঁজ। বিদ্যমান
`../` language মডিউলের বিষয়বস্তু (শব্দ/বাক্য-কাঠামো) ও SRS এখানে
আবার বানানো হয়নি; পাঠ শুধু রেফারেন্স ধরে।

- `service.js` — `LanguagePathService`, `VocabularyTrainer`; পোর্ট:
  `contentSource`, `evidenceVerifier`, `speechJudge`, `childSafety`,
  `auditSink`, `srsPort`। পোর্ট না বাঁধলে সৎ আটকানো/`unavailable`,
  ভুয়া সাফল্য নয়।
- `routes.js` — `createLanguageLearningRoutes(service)` handler
  factory; সার্ভারে wiring coordinator-এর, এখানে wired নয়।
- `screen.js` — ভাষা বাছাই, পথ/পাঠ, শব্দ অনুশীলন, উচ্চারণ পর্দা
  (বাংলা/EN, RTL isolate, সৎ খালি অবস্থা)।
- `migrations/0001_language_learning.sql` (+ down) — tenant_id,
  composite FK, forced RLS; লাইভ PostgreSQL-এ চালানো হয়নি।
- `tests/` — নিজের QA ও security পরীক্ষা।

নকশা: `docs/architecture/steps-0311-0315-language-learning-design.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
