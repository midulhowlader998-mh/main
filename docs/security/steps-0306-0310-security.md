# ধাপ ৩০৬–৩১০ — মূল্যায়ন: Security

পরীক্ষা: `learning/assessment/tests/security.test.js` **৮/৮ পাস**
(`node --test tests/*.test.js`, মূল পরীক্ষাসহ মোট ১৮/১৮)।
আক্রমণ সরাসরি service/API স্তরে চালানো, পর্দা এড়িয়ে।

## অপব্যবহারের চেষ্টা ও ফল (৮টি)
1. **উত্তর-চাবি আগেভাগে টানা:** শিক্ষার্থীর মূল্যায়ন-view, তালিকা,
   চেষ্টার কাগজ ও ফল — কোনোটিতেই `correctOptionIds`, model উত্তর,
   ব্যাখ্যা বা রুব্রিক নেই; জমার পরও `showAnswers: never` থাকলে
   লুকানো; অন্য শিক্ষকও মালিক নন বলে চাবি পান না; মালিক/প্রশাসক
   নিজের কাগজে পান।
2. **অন্যের চেষ্টা/ফল দেখা:** অন্য শিক্ষার্থীর `getAttempt`/
   autosave/জমা সব `NOT_FOUND`; সমষ্টি ফল `FORBIDDEN`; ops শুধু
   গণনা (assessmentId/attemptCount/submittedCount) পায়, চেষ্টা
   শুরু বা তৈরি করতে পারে না।
3. **নম্বর বদলে পাঠানো:** body-র `total/score/percent/passed: 999/
   100/true` ও উত্তরের ভেতরের `earned: 999` উপেক্ষা — সার্ভারের
   হিসাব ০, পাস নয়; body-তে `role: teacher` দিলেও নম্বর দেওয়া
   ৪০৩।
4. **পাস এড়িয়ে দাবি:** লিখিত নম্বর বাকি থাকলে `passed/percent`
   `null` (পাস দাবির পথ নেই); শিক্ষার্থী নিজে নম্বর দিতে পারে না
   (`FORBIDDEN`), প্রশাসক-ভূমিকায় নিজের খাতাও নয়
   (`SELF_MARKING_FORBIDDEN`); চেষ্টা-সীমা পেরিয়ে নতুন চেষ্টা
   `ATTEMPT_LIMIT`।
5. **tenant পেরোনো:** অন্য tenant-এর মূল্যায়ন/চেষ্টা/ফল-প্রকাশ সব
   `NOT_FOUND`, তালিকা ও গণনা ০।
6. **খসড়া/বন্ধ/সময়-জানালা:** খসড়া শিক্ষার্থীর কাছে অদৃশ্য
   (`NOT_FOUND`), বন্ধ মূল্যায়নে চেষ্টা `NOT_PUBLISHED`, ভবিষ্যৎ
   `opensAt`-এ `NOT_OPEN` — সময় সার্ভার-ঘড়িতে।
7. **ভুল উত্তর পুরোটা বাতিল:** অজানা প্রশ্ন/বিকল্পসহ জমা বা
   autosave `VALIDATION`, অর্ধেক সংরক্ষণ হয় না (answers ০, চেষ্টা
   `in_progress`-ই থাকে)।
8. **অন্য শিক্ষকের ব্যবস্থাপনা:** বন্ধ/বাতিল `FORBIDDEN`, প্রশাসক
   পারেন; audit detail-এ উত্তর-চাবি বা model উত্তর নেই।

## সৎ সীমা
In-memory store-এ যাচাই; migration-এ composite tenant FK ও forced
RLS লেখা আছে কিন্তু আসল PostgreSQL-এ চালানো হয়নি — RLS-এর scoped
policy ও session/wiring Coordinator-এর কাজ, wired না হওয়া পর্যন্ত
live দাবি নয়। ভর্তি যাচাই host-এর `courseAccess` port-এর ওপর
নির্ভরশীল; port না থাকলে চেষ্টা শুরুই হয় না। গ্রাহক ০, আয় ০,
পাইলট ০।
