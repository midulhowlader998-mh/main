-- Rollback for 0004_kill_switch_history_deny_all.sql (fees).
-- Restores exactly the 0003 state: app-role SELECT USING (true).
BEGIN;
CREATE POLICY fees_kill_switch_tenant_read
  ON fees_kill_switch_history FOR SELECT USING (true);
COMMIT;
