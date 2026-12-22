-- Steps 646-650 AI assistant rollback. NOT applied to any live database.
DROP TABLE IF EXISTS ai_assistant_audit;
DROP TABLE IF EXISTS ai_assistant_usage_ledger;
DROP TABLE IF EXISTS ai_assistant_actions;
DROP TABLE IF EXISTS ai_assistant_turns;
DROP TABLE IF EXISTS ai_assistant_messages;
DROP TABLE IF EXISTS ai_assistant_sessions;
DROP TABLE IF EXISTS ai_assistant_definitions;
