-- Steps 756-760 incident handling rollback. NOT applied to any live database.
DROP TABLE IF EXISTS platform_incident_audit;
DROP TABLE IF EXISTS platform_incident_notifications;
DROP TABLE IF EXISTS platform_incident_escalations;
DROP TABLE IF EXISTS platform_incident_postmortems;
DROP TABLE IF EXISTS platform_incident_actions;
DROP TABLE IF EXISTS platform_incident_status_updates;
DROP TABLE IF EXISTS platform_incident_timeline;
DROP TABLE IF EXISTS platform_incidents;
DROP FUNCTION IF EXISTS platform_incident_append_only();
