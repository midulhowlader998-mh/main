# ধাপ ৫৬–৬০ — ছবি আপলোড: Security যাচাই

## রায়

**কোড-স্তরে পাস; live ঝুঁকি provider-নির্ভর ও blocked।** ছবির ভান করা
ক্ষতিকর ফাইল, EXIF অবস্থান ফাঁস, অন্যের ছবি বদলানো, key অনুমান, জাল
scan verdict ও হার-সীমা burst — সব আক্রমণ-চেষ্টা আটকেছে। স্থায়ী
storage/processor/scanner না থাকায় live আপলোড এখন blocked; provider
বাছাইয়ের সময় নিচের অবশিষ্ট ঝুঁকিগুলো বন্ধ করতে হবে।

## গণনা

- নিজের attack probe (repo-র বাইরে): **২৯/২৯ আটকানো**, খোলা ০।
- মডিউলের পরীক্ষা ৩০/৩০, QA probe ৩১/৩১, typecheck ০ ত্রুটি
  (QA প্রতিবেদনে বিস্তারিত)।

## আক্রমণ-চেষ্টা ও ফল

| শ্রেণি | চেষ্টা | ফল |
|---|---|---|
| Polyglot (JPEG EOI/PNG IEND/WebP RIFF-এর পরে script) | ৩ | প্রত্যাখ্যান `IMAGE_POLYGLOT` |
| SVG/GIF/exe-কে ছবি সাজানো, declared-type অমিল/`image/svg+xml` | ৫ | প্রত্যাখ্যান; নাম/extension বিশ্বাস করা হয় না |
| Metadata-তে script (JPEG COM, PNG tEXt) | ২ | খুলে ফেলা হয়, stored variant/audit/উত্তরে থাকে না |
| EXIF/GPS ফাঁস (JPEG APP1, PNG eXIf, WebP EXIF/XMP+flag) | ৩ | byte-স্তরে stripped; মূল ছবি রাখা হয় না; DB-তে EXIF/GPS কলামই নেই |
| Decompression bomb (7000×7000), oversize, animated, truncated | ৪ | decode-এর আগেই প্রত্যাখ্যান |
| অন্যের ছবি বদল/মোছা (body-তে accountId, অন্যের delete) | ৩ | mass-assignment প্রত্যাখ্যান; actor শুধু session থেকে |
| Idempotency cross-account replay | ১ | অন্য অ্যাকাউন্ট নিজের asset পায়, ফাঁস নয় |
| Key অনুমান / তথ্য ফাঁস | ৪ | assetId এলোমেলো UUID, storage key উত্তরে নেই, public view-তে শুধু size/url/মাত্রা |
| জাল scan verdict (`signatureVerified:false`), infected | ২ | প্রকাশ নয়; scan অবস্থা কখনো মিথ্যা clean নয় |
| Processor-এর metadata-সহ variant | ১ | পুনঃযাচাইয়ে প্রত্যাখ্যান, প্রকাশ নয় |
| হার-সীমা burst (২০ concurrent, সীমা ২) | ১ | ঠিক ২টি; সংরক্ষণ synchronous, race নেই |

## অবশিষ্ট ঝুঁকি (provider/wiring ধাপে বন্ধ করতে হবে)

1. **Storage provider**: bucket অবশ্যই private হতে হবে; public URL
   শুধু variant-এর জন্য, মূল ছবি নেই বলেই ফাঁসের পৃষ্ঠ ছোট। Signed/
   CDN cache purge delete-এর পর নিশ্চিত করতে হবে — `deletionPending`
   রেকর্ড আছে, কিন্তু CDN-এ পুরোনো ছবি থেকে যাওয়া provider-নীতির
   বিষয়।
2. **Processor**: আসল decoder (libvips/sharp জাতীয়) নিজেই আক্রমণ-পৃষ্ঠ;
   sandbox/সীমা (memory, সময়, pixel) provider বাছাইয়ে বাধ্যতামূলক।
   এখানকার মাত্রা/আকার বাধা ও output পুনঃযাচাই তার বিকল্প নয়।
3. **Scanner**: webhook signature যাচাই host-এর দায়িত্ব
   (`signatureVerified` চুক্তি); scanner না এলে `requireScanClean`
   বন্ধ করা যাবে না — বন্ধ করলে scan-হীন প্রকাশের ঝুঁকি host-এর
   লিখিত সিদ্ধান্ত হতে হবে।
4. **PostgreSQL adapter**: rate/idempotency/publish-এর পারমাণবিকতা
   UNIQUE constraint ও transaction দিয়ে ধরে রাখতে হবে (migration-এ
   constraint আছে); in-memory store বহু-instance-এ এই নিশ্চয়তা দেয় না।
5. **Wiring**: multipart parsing-এ body আকারসীমা, session থেকে actor,
   identity `avatarUrl`-এ শুধু প্রকাশিত variant URL — Coordinator
   যাচাই করবেন। NSFW/অনুপযুক্ত ছবি moderation এই ধাপের বাইরে;
   প্রকাশের আগে moderation লাগবে কিনা পণ্য-সিদ্ধান্ত।
