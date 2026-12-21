# অফলাইন খসড়া (ধাপ ৩৭১–৩৭৫)

সংযোগ ছিন্ন থাকলে লেখা যন্ত্রে থাকে (`DraftStore`, মালিক-ভিত্তিক আলাদা),
সংযোগ ফিরলে সার্ভারে আগে সারিতে রেকর্ড হয়, তারপর মেলানো হয়
(`createOfflineDraftService`)। সারিতে থাকা বা ব্যর্থ হওয়া মানে সার্ভারে
সংরক্ষিত নয়; মিলে যাওয়া খসড়াও চূড়ান্ত জমা নয় — জমা আলাদা ধাপ,
এই মডিউলে নেই। পুরোনো সংস্করণ নতুনের ওপরে ওঠে না: দ্বন্দ্ব রেকর্ড হয়,
দুই লেখাই থাকে, মালিক বেছে নেন।

- পথ: `POST /api/v1/sync/drafts`, `GET /api/v1/sync/drafts/status`,
  `POST /api/v1/sync/drafts/resolve` — Coordinator wired করেছেন
  (`wiring-steps-0366-0390.js`, gate `tenant.resource.read`);
  ভূমিকা membership থেকে, খসড়া মালিক-সীমায়।
- এনক্রিপশন: ৩২-বাইট চাবি দিলে AES-256-GCM ciphertext-ই সংরক্ষিত হয়;
  চাবি না দিলে `encryptionAtRest: false` সৎভাবে জানানো হয়।
- সংরক্ষণ: default in-memory recorded queue (injectable store);
  PostgreSQL persistence ও migration এখনো live PostgreSQL-এ
  চালানো হয়নি — আটকানো।
- গ্রাহক ০, আয় ০, pilot ০।
