# platform/secrets — গোপন তথ্য সুরক্ষা (ধাপ ১৯৬–২০০)

পেমেন্ট/মেইল/বাইরের সেবার চাবি ভান্ডারে (vault) থাকে — কোড, লগ,
ত্রুটি, পর্দা বা প্রতিবেদনে মান কখনো আসে না। নকশা:
`docs/architecture/steps-0196-0200-secret-protection-design.md`।

- `service.js` — সংজ্ঞা (সার্ভার-ঘোষিত), পরিবেশে-বাঁধা
  `vault://<env>/<service>/<NAME>` রেফারেন্স, মান-না-পড়া status,
  `bootCheck` (আটকানো মডিউলের সৎ তালিকা), শুধু ঘোষিত consumer
  মডিউলের জন্য server-internal `resolveForServer`, ঘূর্ণন
  (verify → consumer ack+self-check → পুরোনো revoke → যাচাই;
  জরুরি পথে আগে revoke), `checkPresentedVersion` (ওয়েবহুক),
  `scanForLeaks`/`redact` (শুধু label, মিলে-যাওয়া লেখা নয়)।
- `routes.js` — `GET /api/admin/secrets/status`,
  `POST /api/admin/secrets/rotate`; মান-বহনকারী ক্ষেত্র থাকলেই
  প্রত্যাখ্যান। Shared wiring/OpenAPI Coordinator-এর — wired না
  হওয়া পর্যন্ত live নয়।
- `screen.js` — অবস্থা (মান দেখায় না) ও ঘূর্ণনের ফলাফল পর্দা,
  বাংলা/ইংরেজি, পাঠ্য-লেবেল, ≥৪৪px।
- `migrations/` — `secret_references` + `secret_access_log`
  (মান-ক্ষেত্র নেই), RLS forced।
- Port: `vaultPort` (describe/read/verify/revoke/isValid),
  `consumerPort.reloadModule`, `auditPort.record` — host দেয়;
  অনুপস্থিত হলে নির্দিষ্ট 503, ভুয়া সাফল্য নয়। আসল vault/provider
  এই পরিবেশে নেই: সেই অংশ আটকানো, প্রমাণিত নয়।
