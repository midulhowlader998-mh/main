-- Down for 0001_identity_verification (steps 201-205). Drops only
-- this topic's own tables; reversible_with_data_loss (case,
-- document-metadata, decision and grant history is lost).
DROP TRIGGER IF EXISTS verification_decisions_no_update
  ON verification_decisions;
DROP FUNCTION IF EXISTS verification_decisions_immutable();
DROP TABLE IF EXISTS verification_access_grants;
DROP TABLE IF EXISTS verification_decisions;
DROP TABLE IF EXISTS verification_documents;
DROP TABLE IF EXISTS verification_cases;
