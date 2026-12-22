-- Steps 566-570 CLI rollback. NOT applied to any live database.
DROP TABLE IF EXISTS cli_audit;
DROP TABLE IF EXISTS cli_command_runs;
DROP TABLE IF EXISTS cli_submissions;
DROP TABLE IF EXISTS cli_packages;
DROP TABLE IF EXISTS cli_projects;
DROP TABLE IF EXISTS cli_profiles;
DROP TABLE IF EXISTS cli_device_sessions;
DROP TABLE IF EXISTS cli_api_keys;
