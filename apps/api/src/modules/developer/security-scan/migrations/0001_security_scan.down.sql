-- Steps 681-685 security scan rollback. NOT applied to any live database.
DROP TABLE IF EXISTS developer_security_scan_audit;
DROP TABLE IF EXISTS developer_security_scan_appeals;
DROP TABLE IF EXISTS developer_security_scan_findings;
DROP TABLE IF EXISTS developer_security_scans;
