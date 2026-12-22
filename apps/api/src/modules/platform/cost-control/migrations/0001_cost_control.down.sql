-- Steps 766-770 cost control rollback. NOT applied to any live database.
DROP TABLE IF EXISTS infra_cost_audit;
DROP TABLE IF EXISTS infra_cost_notifications;
DROP TABLE IF EXISTS infra_cost_alerts;
DROP TABLE IF EXISTS infra_cost_evaluations;
DROP TABLE IF EXISTS infra_cost_budgets;
DROP TABLE IF EXISTS infra_cost_budget_proposals;
