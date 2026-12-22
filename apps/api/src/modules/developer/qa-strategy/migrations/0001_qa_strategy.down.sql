-- Steps 726-730 QA strategy rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_qa_audit;
DROP TABLE IF EXISTS developer_qa_defects;
DROP TABLE IF EXISTS developer_qa_results;
DROP TABLE IF EXISTS developer_qa_cases;
DROP TABLE IF EXISTS developer_qa_plans;
