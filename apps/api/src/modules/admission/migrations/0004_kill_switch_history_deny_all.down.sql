-- Rollback for 0004_kill_switch_history_deny_all.sql (admission).
-- Restores exactly the 0003 state: app-role SELECT USING (true).
BEGIN;
CREATE POLICY admission_kill_switch_tenant_read
  ON admission_kill_switch_history FOR SELECT USING (true);
COMMIT;
