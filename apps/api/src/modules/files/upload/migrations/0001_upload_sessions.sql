-- ধাপ 81–85 ফাইল আপলোড: upload session নথি (PostgreSQL)।
-- বিদ্যমান files_files (মেটাডেটা) বদলানো হয় না; session তার উপর বসে।
-- Coordinator shared migration ক্রমে যুক্ত করবেন — জীবন্ত PostgreSQL-এ
-- এখনো প্রয়োগ/প্রমাণ হয়নি (সৎ সীমা)। storage_key এখানে নেই: তা
-- হোস্ট/storage adapter-এর গোপন, API/পর্দায় কখনো যায় না।
BEGIN;

CREATE TABLE files_upload_sessions (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  owner_id        text NOT NULL,
  file_id         text NOT NULL REFERENCES files_files(id),
  context         text NOT NULL CHECK (context IN
                    ('profile_photo','document','attachment','course_material','media')),
  state           text NOT NULL CHECK (state IN
                    ('uploading','completed_pending_verification','cancelled','failed','expired')),
  declared_bytes  bigint NOT NULL CHECK (declared_bytes > 0),
  bytes_received  bigint NOT NULL DEFAULT 0
                    CHECK (bytes_received >= 0 AND bytes_received <= declared_bytes),
  error_code      text,
  expires_at      timestamptz NOT NULL,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- সম্পূর্ণ মানে সব বাইট পৌঁছেছে; অর্ধেক আপলোড সম্পূর্ণ সাজতে পারে না।
  CHECK (state <> 'completed_pending_verification'
         OR (bytes_received = declared_bytes AND completed_at IS NOT NULL))
);

CREATE INDEX files_upload_sessions_owner_state_idx
  ON files_upload_sessions (tenant_id, owner_id, state);
CREATE INDEX files_upload_sessions_expiry_idx
  ON files_upload_sessions (expires_at) WHERE state = 'uploading';

ALTER TABLE files_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_upload_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY files_upload_sessions_tenant_isolation ON files_upload_sessions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

COMMIT;
