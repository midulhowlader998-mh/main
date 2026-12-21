-- Down migration for steps 446-450 dispute submodule.
DROP TABLE IF EXISTS freelance_dispute_idempotency;
DROP TABLE IF EXISTS freelance_dispute_events;
DROP TABLE IF EXISTS freelance_dispute_appeals;
DROP TABLE IF EXISTS freelance_dispute_decisions;
DROP TABLE IF EXISTS freelance_dispute_evidence;
DROP TABLE IF EXISTS freelance_disputes;
