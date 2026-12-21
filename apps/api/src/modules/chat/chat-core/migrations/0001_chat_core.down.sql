-- Steps 491-495 chat core rollback. NOT applied to any live database.
DROP TABLE IF EXISTS chat_core_events;
DROP TABLE IF EXISTS chat_core_safety_flags;
DROP TABLE IF EXISTS chat_core_mediator_grants;
DROP TABLE IF EXISTS chat_core_reports;
DROP TABLE IF EXISTS chat_core_blocks;
DROP TABLE IF EXISTS chat_core_edit_history;
DROP TABLE IF EXISTS chat_core_attachments;
DROP TABLE IF EXISTS chat_core_delivery_receipts;
DROP TABLE IF EXISTS chat_core_messages;
DROP TABLE IF EXISTS chat_core_verified_relations;
DROP TABLE IF EXISTS chat_core_participants;
DROP TABLE IF EXISTS chat_core_conversations;
