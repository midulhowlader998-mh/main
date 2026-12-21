-- Down: session নথি ফেলে দেয়; files_files ও হোস্টের বাইট অক্ষত থাকে।
BEGIN;
DROP TABLE IF EXISTS files_upload_sessions;
COMMIT;
