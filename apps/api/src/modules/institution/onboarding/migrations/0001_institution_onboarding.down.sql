-- Rollback for onboarding/0001: drops only this topic's five
-- tables, audit/claims/assignments/steps before drafts.
-- Reversible with data loss: onboarding drafts and claims are lost.
DROP TABLE IF EXISTS institution_onboarding_audit;
DROP TABLE IF EXISTS institution_admin_assignments;
DROP TABLE IF EXISTS institution_subdomain_claims;
DROP TABLE IF EXISTS institution_onboarding_steps;
DROP TABLE IF EXISTS institution_onboarding_drafts;
