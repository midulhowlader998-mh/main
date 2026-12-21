# platform/restore-drill — পুনরুদ্ধার মহড়া (ধাপ ১৫৬–১৬০)

ব্যাকআপ থেকে আলাদা পরিবেশে তথ্য ফিরিয়ে এনে প্রমাণ করা যে পুনরুদ্ধার
সত্যিই কাজ করে। নকশা:
`docs/architecture/steps-0156-0160-restore-drill-design.md`।

## API (host wiring Coordinator-এর; এখনো live দাবি নয়)
- `POST /api/admin/restore-drills` — শুধু `platform_admin`।
  Body: `{ backupArtifactId, environmentId: "drill-…", idempotencyKey? }`।
  Body-র status/counts/role/tenantId উপেক্ষা হয়।
- `GET /api/admin/restore-drills/{id}` ও `GET /api/admin/restore-drills`
  — `platform_admin` / `qa_engineer` / `security_auditor` (শুধু পড়া)।

## নিয়ম
- শুধু অখণ্ডতা-যাচাই পাস করা, এনক্রিপ্ট করা ব্যাকআপ; গণনা ব্যাকআপের
  manifest থেকে, client থেকে নয়। চাবিসহ ব্যাকআপ প্রত্যাখ্যান।
- পরিবেশ শুধু `drill-…`; চলমান পরিবেশের নাম/পরিচয় ও provision-এ
  `isolated !== true` বা আসল গোপন চাবি থাকলে পুনরুদ্ধার শুরু হয় না।
- ৮টি check: environment_isolation, secret_isolation, artifact_opened,
  migration_version, table_counts, file_store, smoke_flow, teardown।
  সব পাস + teardown সফল হলেই `passed`; smoke না চললে `incomplete`;
  teardown ব্যর্থ হলে `teardown_failed` + `alert: true`।
- Teardown সব পথে চেষ্টা হয়; ব্যর্থ মহড়ার রেকর্ড লুকানো হয় না;
  প্রতিবেদন বদলানোর API নেই। Port ত্রুটি-বার্তা রেকর্ডে যায় না।
- এক পরিবেশে একসঙ্গে একটি মহড়া; idempotency key-তে একই ফল;
  actor-প্রতি default ৫টি মহড়া/ঘণ্টা (host বদলাতে পারে)।

## Host port (আসল বাঁধন Coordinator-এর)
`backupPort.getArtifact(id)`, `restorePort.provision/restore/smoke/
teardown`, ঐচ্ছিক `auditPort.record(event)` — আকার `service.js`-এর
শীর্ষে। Port না থাকলে `RESTORE_NOT_CONFIGURED` (503), ভুয়া সফল নয়।
পরীক্ষার fake port শুধু যুক্তি প্রমাণ করে; আসল PostgreSQL/object-store
পুনরুদ্ধার ব্যাকআপ মডিউল (১৫১–১৫৫) ও আলাদা পরিবেশ বাঁধার পরেই
প্রমাণিত হবে। Store এখন in-memory reference; PostgreSQL adapter একই
interface-এ বসবে (`migrations/0001_restore_drill.sql`, জীবন্ত PG-তে
চালানো হয়নি)। হার-সীমা প্রক্রিয়া-ভেতরের; ভাগ করা limiter
Coordinator-এর।
