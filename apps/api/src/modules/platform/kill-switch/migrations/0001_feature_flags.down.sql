-- Down for 0001_feature_flags (steps 191-195): drops only this
-- topic's own tables, in dependency order. Dropping them loses the
-- switch state and its change history, so this down step itself is
-- classified reversible_with_data_loss under the rollback release
-- gate (steps 186-190) and needs a verified backup plus approval.
DROP TABLE IF EXISTS flag_evaluations;
DROP TABLE IF EXISTS flag_changes;
DROP TABLE IF EXISTS feature_flags;
