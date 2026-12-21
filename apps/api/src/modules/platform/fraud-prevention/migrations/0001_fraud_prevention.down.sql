-- Down: drop only what 0001 created, children first.
BEGIN;
DROP TABLE IF EXISTS risk_reviews;
DROP TABLE IF EXISTS risk_actions;
DROP TABLE IF EXISTS risk_signals;
DROP TABLE IF EXISTS risk_assessments;
DROP TABLE IF EXISTS risk_rules;
COMMIT;
