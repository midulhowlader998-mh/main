-- Steps 741-745 role verification rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_role_verification_audit;
DROP TABLE IF EXISTS developer_role_verification_grants;
