# ০২ — মডিউল তালিকা ও মালিকানা

## ভিত্তি মডিউল (সবার আগে)

| মডিউল | দায়িত্ব | মালিক ভূমিকা |
|---|---|---|
| identity | অ্যাকাউন্ট, লগইন, সেশন, পাসকি, পুনরুদ্ধার | Backend + Security |
| tenancy | প্রতিষ্ঠান/দোকান/স্পেস, সাবডোমেইন, সদস্যপদ | Backend |
| rbac | ভূমিকা, অনুমতি, অনুমতি-ম্যাট্রিক্স | Security |
| reputation | সুনাম-স্কোর, ব্যাজ, ইতিহাস | Backend |
| wallet-ledger | দ্বি-প্রবেশ খতিয়ান, ব্যালেন্স, পেআউট অনুরোধ | Backend + Finance |
| billing | প্ল্যান, সাবস্ক্রিপশন, চালান, কর হিসাব | Backend |
| payments | গেটওয়ে অ্যাডাপ্টার, ওয়েবহুক যাচাই, ফেরত | Backend |
| notifications | মেইল, SMS, পুশ, ভেতরের বার্তা — সৎ অবস্থাসহ | Backend |
| files | আপলোড, ভাইরাস যাচাই, স্বাক্ষরিত লিংক | Backend |
| audit | অপরিবর্তনীয় কাজের খাতা, হ্যাশ-শৃঙ্খল | Security |

## শেখা মডিউল

institution (অনবোর্ডিং, ক্লাস, সেকশন, বিষয়), routine, attendance, exam-result, fees, admission, courses, books, language (৯১ ভাষা), question-bank, certificates, ai-teacher-bridge, child-safety।

## আয় ও কমিউনিটি মডিউল

digital-shop, creator, freelance, portfolio, affiliate, orders (চেকআউট, এসক্রো অবস্থা, ফেরত), chat, community, moderation, search, anti-fraud।

## ডেভেলপার ও AI মডিউল

theme-engine, plugin-sandbox, sdk-cli, directory (থিম/প্লাগইন বাজার), review-queue, revenue-share, ai-gateway (মডেল রাউটিং, খরচের ছাদ, প্রম্পট নিরাপত্তা), automation-market, webhooks, api-keys।

## নির্ভরতার নিয়ম

1. ভিত্তি মডিউল অন্য কোনো মডিউলের ওপর নির্ভর করে না।
2. শেখা/আয়/ডেভেলপার মডিউল শুধু ভিত্তির প্রকাশিত ইন্টারফেস ব্যবহার করে।
3. দুই ক্ষেত্রের মডিউল পরস্পরকে সরাসরি ডাকে না; ঘটনা দিয়ে কথা বলে।
4. প্রতিটি মডিউলের নিজের টেবিলের নামে মডিউলের উপসর্গ; অন্যের টেবিলে লেখা নিষিদ্ধ।
5. মডিউল বন্ধ করার সুইচ (kill-switch) প্রতিটিতে; বন্ধ হলে বাকিরা চলে।
6. নতুন মডিউল মানেই: মালিক, টেবিল তালিকা, API তালিকা, অনুমতি তালিকা, QA কার্ড, বন্ধ-সুইচ — ছয়টা ছাড়া চালু নয়।

## সাইট-ধরন মডিউল (অধ্যায় ৫৩)

site-builder (কনটেন্ট টাইপ, ফিল্ড, ট্যাক্সোনমি, পৃষ্ঠা নির্মাতা, ছাঁচ-ভান্ডার), forms, blog, newsroom, jobs, directory-general, classified-digital, booking-online, membership-content, multivendor, podcast, wiki-docs, helpdesk, crm-lite, auction-digital, nonprofit, events-online, landing। প্রতিটির পূর্ণ সিদ্ধান্ত ও ডিজিটাল-সীমা: `docs/SITE-TYPES-COVERAGE-BANGLA.md`। শারীরিক পণ্য, রিয়েল এস্টেট লেনদেন, রেস্তোরাঁ, হোটেল, ডেটিং, জুয়া — মডিউল হবে না।
