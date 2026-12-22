-- Steps 751-755 release process reversal. NOT applied to
-- any live database.
DROP TABLE IF EXISTS release_process_audit;
DROP TABLE IF EXISTS release_process_rollout_events;
DROP TABLE IF EXISTS release_process_approvals;
DROP TABLE IF EXISTS release_process_gates;
DROP TABLE IF EXISTS release_process_candidates;
