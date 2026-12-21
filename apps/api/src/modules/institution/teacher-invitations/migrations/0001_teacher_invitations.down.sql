-- Down for 0001_teacher_invitations: drops only this topic's three
-- tables. Reversible with data loss (invitation/membership history);
-- run only under the rollback gate (steps 186-190) with a verified
-- backup.
BEGIN;
DROP TABLE IF EXISTS teacher_invitation_audit;
ALTER TABLE IF EXISTS teacher_invitations
  DROP CONSTRAINT IF EXISTS teacher_invitations_member_fk;
DROP TABLE IF EXISTS institution_members;
DROP TABLE IF EXISTS teacher_invitations;
COMMIT;
