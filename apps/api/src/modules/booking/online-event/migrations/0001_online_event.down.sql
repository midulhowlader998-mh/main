-- Down migration for steps 546-550 online event (not applied live).
DROP TABLE IF EXISTS online_event_audit;
DROP TABLE IF EXISTS online_event_attendance;
DROP TABLE IF EXISTS online_event_waitlist;
DROP TABLE IF EXISTS online_event_registrations;
DROP TABLE IF EXISTS online_event_sessions;
DROP TABLE IF EXISTS online_event_events;
