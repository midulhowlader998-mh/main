-- Steps 641-645 prompt safety rollback. NOT applied to any live database.
DROP TABLE IF EXISTS ai_safety_audit;
DROP TABLE IF EXISTS ai_safety_appeals;
DROP TABLE IF EXISTS ai_safety_events;
DROP TABLE IF EXISTS ai_prompt_policies;
