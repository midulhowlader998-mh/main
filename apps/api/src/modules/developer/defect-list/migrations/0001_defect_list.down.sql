-- Steps 746-750 defect list rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_defect_audit;
DROP TABLE IF EXISTS developer_defect_attachments;
DROP TABLE IF EXISTS developer_defect_comments;
DROP TABLE IF EXISTS developer_defects;
