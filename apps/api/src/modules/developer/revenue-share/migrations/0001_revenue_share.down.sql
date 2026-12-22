-- Steps 596-600 revenue share rollback. NOT applied to any live database.
DROP TABLE IF EXISTS revenue_audit;
DROP TABLE IF EXISTS revenue_payouts;
DROP TABLE IF EXISTS revenue_statements;
DROP TABLE IF EXISTS revenue_ledger_entries;
DROP TABLE IF EXISTS revenue_share_rules;
