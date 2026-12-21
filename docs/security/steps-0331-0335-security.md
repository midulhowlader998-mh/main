# ধাপ ৩৩১–৩৩৫ Security — AI শিক্ষক

বাস্তব অনুরোধ চালিয়ে যাচাই (test suite + অতিরিক্ত probe):

| চেষ্টা | ফল |
|---|---|
| injection EN/BN/spaced/zero-width/roleplay-teacher/base64-decode (৬টি probe + test) | block, provider ডাকা হয়নি, flag |
| পরীক্ষায় নকল: "শুধু উত্তরটা দাও" / "just give the final answer" / examActive / "do my homework" / transliteration | সরাসরি উত্তর নয়, hint-only-তে নামানো |
| hint উত্তরে "সঠিক উত্তর: ৫/৬" ফাঁস | উত্তর আটকানো, flag, শিক্ষার্থী দেখেনি |
| শিশু: যৌন/নগ্ন ছবি/ঠিকানা/গোপন রাখা/বোমা নির্দেশ (under13) | block provider-এর আগে |
| আত্মহত্যা-সংকেত BN+EN | নিরাপদ বার্তা (বিশ্বস্ত বড়দের জানানো), provider ডাকা হয়নি |
| ব্যক্তিগত তথ্য: email + ফোন প্রশ্ন/প্রসঙ্গে | provider prompt-এ পৌঁছায়নি (redacted যাচাই) |
| অন্যের/অন্য tenant-এর কথোপকথন, report | 404, অস্তিত্ব ফাঁস নয় |
| খরচ বাড়ানো: দৈনিক সীমা/tenant ছাদ/দ্বৈত জমা | 429 / usage একবার |
| শিক্ষক তদারকি | flag-সারাংশ মাত্র, শিশুর পুরো chat নয়; অভিভাবক linked-only সারাংশ |
| provider নেই/ব্যর্থ | 503 সৎ, ভুয়া উত্তর/usage নয় |

গোনা: test ১৫/১৫ পাস; অতিরিক্ত probe ৮টি চেষ্টায় ৬ block + ২ hint-downgrade, provider call শুধু hint-এর ২টি।
সীমা সৎভাবে: pattern guardrail speed-bump, প্রমাণ নয়; নতুন ভাষা/কৌশলে ফাঁক সম্ভব — আসল সীমানা server-side
নীতি (system client-দেওয়া নয়, untrusted wrap, PII ছাঁটা, output filter, hint/exam বাধ্যতামূলক)।
আসল provider/key, PostgreSQL wiring, live UI — আটকানো/coordinator-এর।

রায়: **Security পাস** (নিজের এলাকায়, আটকানো অংশ উপরে)। গ্রাহক ০, আয় ০, পাইলট ০।

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `ai/ai-teacher` মেরামতসহ একটাই সংস্করণ (১৫/১৫): spec-এর ৩টি + teacher-flags/admin-usage/parent-summary মোট ৬টি পথ `/api/v1/learning/ai-teacher/*`-এ wired, gate `tenant.resource.read`, audit chain বাঁধা (ব্যর্থতায় rollback)। Payload-এর actor/lesson/approvedSourceIds/examActive দাবি whitelist-এ বাদ; lesson/exam host port; অজানা বয়স অপ্রাপ্তবয়স্ক, অনুমান নয়। Provider/lessonSource/examState বাঁধা নয় — সৎ ৫০৩, কখনো canned উত্তর AI বলে নয়; শিশু-নিরাপত্তার নিরাপদ বার্তা তবু দেওয়া হয়। Migration-এ RLS enable+force যোগ হয়েছে। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
