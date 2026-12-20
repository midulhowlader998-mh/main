# মান-ভিত্তিক কাজের সূচি — ঠিক ১০০০ ধাপ, প্রতিটি বিস্তারিত

আগের এক লাইনের ১০০০ ধাপের তালিকা বাতিল। এই নথিতে ঠিক **১০০০টি ধাপ** — ২০০টি বিষয়, প্রতিটি বিষয়ে ৫টি পর্যায় (ক: Architect নকশা, খ: মূল প্রবাহ, গ: পর্দা ও API মিলন, ঘ: প্রান্তিক অবস্থা, ঙ: Security যাচাই) — এবং প্রতিটি ধাপ কমপক্ষে ৩০০ শব্দে বিস্তারিত লেখা: উদ্দেশ্য ও পরিধি (কী আছে, কী নেই), কোথায় কাজ হবে (মডিউল, তথ্য-টেবিল, API ও পর্দা নির্দিষ্ট করে), ইনপুট ও নির্ভরতা, Architect কী নকশা করবেন, Developer ধাপে ধাপে কীভাবে বানাবেন, QA Engineer কী কী পরীক্ষা চালাবেন, Security কী যাচাই করবেন, ব্যর্থ হলে Architect-এর কাছে ফেরত ও পুনঃচক্র, এবং গ্রহণযোগ্যতার শর্ত ও গণনাভিত্তিক প্রমাণ।

## প্রতিটি ধাপের বাধ্যতামূলক চক্র

**Architect → Developer → QA Engineer → Security।** Architect ধাপের নকশা করেন, Developer বানান, QA Engineer সব পরীক্ষা করেন, Security যাচাই করেন। যেকোনো জায়গায় সমস্যা পেলে কাজ Architect-এর কাছে ফিরে যায়, Developer সমাধান করেন, QA আবার দেখেন পুরোনো সমস্যা আছে কিনা ও নতুন সমস্যা তৈরি হয়েছে কিনা, Security আবার যাচাই করেন। এই চক্র ততক্ষণ চলে যতক্ষণ সব পাস না করে। সব পাস হলে মূল এজেন্ট নিজে ধাপটি যাচাই করে পরের ধাপ শুরু করবেন; কারো অনুমতির অপেক্ষায় কাজ থামবে না, GitHub পুশের অনুমতি আটকে থাকলেও পরের কাজ শুরু হয়ে যাবে। মান ঢিলা করা নিষেধ: দরজা বাদ দিয়ে, পরীক্ষা কমিয়ে বা ভুয়া সাফল্য দেখিয়ে কোনো ধাপ পার করা যায় না। সরবরাহকারী, লাইসেন্স বা আইনি সিদ্ধান্ত আটকালে অবস্থা সৎভাবে আটকানো লেখা হয়, সফল বলা হয় না। সামাজিক ফিড এখন নয়। ডিজিটাল-সীমা অটল: শারীরিক পণ্য, রিয়েল এস্টেট লেনদেন, রেস্তোরাঁ, হোটেল, ভ্রমণ, ডেটিং, জুয়া নেই। গ্রাহক, আয় ও পাইলট এখন ০ — কোনো ধাপের বিবরণে সাফল্য বানানো হয়নি।

## বিস্তারিত ধাপ কোথায় আছে

পুরো ১০০০ ধাপের বিস্তারিত বিবরণ নিচের ফাইলগুলোতে ভাগ করা আছে; পরপর পড়লে ধাপ ১ থেকে ১০০০ পর্যন্ত একটাও বাদ নেই:

- [steps-0001-0032.md](quality-schedule-parts/chunks/steps-0001-0032.md)
- [steps-0033-0065.md](quality-schedule-parts/chunks/steps-0033-0065.md)
- [steps-0066-0099.md](quality-schedule-parts/chunks/steps-0066-0099.md)
- [steps-0100-0100.md](quality-schedule-parts/chunks/steps-0100-0100.md)
- [steps-0101-0120.md](quality-schedule-parts/chunks/steps-0101-0120.md)
- [steps-0121-0142.md](quality-schedule-parts/chunks/steps-0121-0142.md)
- [steps-0143-0165.md](quality-schedule-parts/chunks/steps-0143-0165.md)
- [steps-0166-0188.md](quality-schedule-parts/chunks/steps-0166-0188.md)
- [steps-0189-0200.md](quality-schedule-parts/chunks/steps-0189-0200.md)
- [steps-0201-0234.md](quality-schedule-parts/chunks/steps-0201-0234.md)
- [steps-0235-0269.md](quality-schedule-parts/chunks/steps-0235-0269.md)
- [steps-0270-0300.md](quality-schedule-parts/chunks/steps-0270-0300.md)
- [steps-0301-0321.md](quality-schedule-parts/chunks/steps-0301-0321.md)
- [steps-0322-0343.md](quality-schedule-parts/chunks/steps-0322-0343.md)
- [steps-0344-0365.md](quality-schedule-parts/chunks/steps-0344-0365.md)
- [steps-0366-0387.md](quality-schedule-parts/chunks/steps-0366-0387.md)
- [steps-0388-0400.md](quality-schedule-parts/chunks/steps-0388-0400.md)
- [steps-0401-0430.md](quality-schedule-parts/chunks/steps-0401-0430.md)
- [steps-0431-0462.md](quality-schedule-parts/chunks/steps-0431-0462.md)
- [steps-0463-0494.md](quality-schedule-parts/chunks/steps-0463-0494.md)
- [steps-0495-0500.md](quality-schedule-parts/chunks/steps-0495-0500.md)
- [steps-0501-0543.md](quality-schedule-parts/chunks/steps-0501-0543.md)
- [steps-0544-0588.md](quality-schedule-parts/chunks/steps-0544-0588.md)
- [steps-0589-0600.md](quality-schedule-parts/chunks/steps-0589-0600.md)
- [steps-0601-0625.md](quality-schedule-parts/chunks/steps-0601-0625.md)
- [steps-0626-0651.md](quality-schedule-parts/chunks/steps-0626-0651.md)
- [steps-0652-0677.md](quality-schedule-parts/chunks/steps-0652-0677.md)
- [steps-0678-0700.md](quality-schedule-parts/chunks/steps-0678-0700.md)
- [steps-0701-0728.md](quality-schedule-parts/chunks/steps-0701-0728.md)
- [steps-0729-0757.md](quality-schedule-parts/chunks/steps-0729-0757.md)
- [steps-0758-0787.md](quality-schedule-parts/chunks/steps-0758-0787.md)
- [steps-0788-0800.md](quality-schedule-parts/chunks/steps-0788-0800.md)
- [steps-0801-0828.md](quality-schedule-parts/chunks/steps-0801-0828.md)
- [steps-0829-0858.md](quality-schedule-parts/chunks/steps-0829-0858.md)
- [steps-0859-0889.md](quality-schedule-parts/chunks/steps-0859-0889.md)
- [steps-0890-0900.md](quality-schedule-parts/chunks/steps-0890-0900.md)
- [steps-0901-0923.md](quality-schedule-parts/chunks/steps-0901-0923.md)
- [steps-0924-0946.md](quality-schedule-parts/chunks/steps-0924-0946.md)
- [steps-0947-0970.md](quality-schedule-parts/chunks/steps-0947-0970.md)
- [steps-0971-0993.md](quality-schedule-parts/chunks/steps-0971-0993.md)
- [steps-0994-1000.md](quality-schedule-parts/chunks/steps-0994-1000.md)

এক ফাইলে পুরো নথির স্থানীয় অনুলিপি: `docs/QUALITY-SCHEDULE-DETAILED-BANGLA.md` (আকার বড় বলে রিপোতে উপরের খণ্ড ফাইলগুলোই মূল)।

## যাচাইয়ের গণনা

- ধাপ-শিরোনাম: ঠিক ১০০০টি, ক্রম ১–১০০০, ফাঁক বা দ্বৈত নেই; বিষয়ের নাম আগের সূচির সঙ্গে হুবহু মিলেছে, একটাও বাদ নেই।
- প্রতিটি ধাপের মূল লেখা (শিরোনাম বাদে): সর্বনিম্ন ৩৭৩ শব্দ, সর্বোচ্চ ১০১২ শব্দ, মোট ৬৭১৭৫৩ শব্দ; ৩০০ শব্দের নিচে কোনো ধাপ নেই।
- প্রতিটি ধাপে Architect, Developer, QA Engineer ও Security — চার ভূমিকার কাজই লেখা আছে।
