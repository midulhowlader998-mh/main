-- Steps 656-660 SSO identity provider rollback. NOT applied to any live database.
DROP TABLE IF EXISTS sso_audit;
DROP TABLE IF EXISTS sso_tokens;
DROP TABLE IF EXISTS sso_codes;
DROP TABLE IF EXISTS sso_consents;
DROP TABLE IF EXISTS sso_authorization_requests;
DROP TABLE IF EXISTS sso_clients;
