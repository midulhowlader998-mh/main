/**
 * Mandatory audit-event catalog (steps 66-70).
 *
 * The design question "which events MUST be recorded" has exactly one
 * written answer, here, so every module, QA and Security count against
 * the same list. `AuditService.mandatoryCoverage()` reports which of
 * these actions are present in a tenant's retained chain and how often
 * — presence in the ledger, honestly labelled. Whether every module
 * actually emits its events is wiring work; coverage makes a missing
 * emitter visible instead of letting it pass silently.
 *
 * Actions are dot-namespaced like every audit action. Adding an action
 * is a design decision (update this list + the design doc); removing
 * one needs the same, because coverage history is compared over time.
 */
const ev = (action, category, bn, en) =>
  Object.freeze({ action, category, label: Object.freeze({ bn, en }) });

export const MANDATORY_AUDIT_EVENTS = Object.freeze([
  // identity
  ev("identity.login", "identity", "লগইন (সফল/ব্যর্থ)", "Login (success/failure)"),
  ev("identity.logout", "identity", "লগআউট", "Logout"),
  ev("identity.password_changed", "identity", "পাসওয়ার্ড বদল", "Password changed"),
  ev("identity.password_reset", "identity", "পাসওয়ার্ড পুনরুদ্ধার", "Password reset"),
  ev("identity.passkey_changed", "identity", "পাসকি যোগ/সরানো", "Passkey added/removed"),
  ev("identity.mfa_changed", "identity", "দ্বি-স্তর যাচাই বদল", "MFA changed"),
  ev("identity.session_revoked", "identity", "সেশন বাতিল", "Session revoked"),
  // access control
  ev("rbac.role_changed", "rbac", "ভূমিকা বদল", "Role changed"),
  ev("rbac.permission_changed", "rbac", "অনুমতি বদল", "Permission changed"),
  ev("api_key.created", "rbac", "API key তৈরি", "API key created"),
  ev("api_key.revoked", "rbac", "API key বাতিল", "API key revoked"),
  // tenant lifecycle
  ev("tenant.created", "tenant", "ভাড়াটে তৈরি", "Tenant created"),
  ev("tenant.member_removed", "tenant", "সদস্য সরানো", "Member removed"),
  ev("tenant.settings_changed", "tenant", "ভাড়াটে সেটিংস বদল", "Tenant settings changed"),
  // money
  ev("billing.payment_recorded", "billing", "অর্থপ্রদান নথিভুক্ত", "Payment recorded"),
  ev("billing.refund_recorded", "billing", "ফেরত নথিভুক্ত", "Refund recorded"),
  ev("wallet.balance_changed", "billing", "ওয়ালেট ব্যালেন্স বদল", "Wallet balance changed"),
  // data
  ev("data.exported", "data", "তথ্য রপ্তানি", "Data exported"),
  ev("data.deleted", "data", "তথ্য মোছা", "Data deleted"),
  // the ledger itself
  ev("audit.exported", "audit", "অডিট খাতা রপ্তানি", "Audit ledger exported"),
  ev("audit.legal_hold_set", "audit", "আইনি আটক বসানো", "Legal hold set"),
  ev("audit.legal_hold_released", "audit", "আইনি আটক তোলা", "Legal hold released"),
  ev("audit.retention_purged", "audit", "সংরক্ষণ-মেয়াদে মোছা", "Retention purge"),
  ev("audit.kill_switch_changed", "audit", "কিল-সুইচ বদল", "Kill-switch changed"),
  ev("audit.rate_limited", "audit", "হার-সীমা লঙ্ঘন", "Append rate limit breached"),
  // security response
  ev("security.account_locked", "security", "হিসাব আটকানো", "Account locked"),
]);

export const MANDATORY_ACTIONS = Object.freeze(
  MANDATORY_AUDIT_EVENTS.map((e) => e.action));
const MANDATORY_SET = new Set(MANDATORY_ACTIONS);
export const isMandatoryAction = (action) => MANDATORY_SET.has(action);
export const mandatoryEvent = (action) =>
  MANDATORY_AUDIT_EVENTS.find((e) => e.action === action) ?? null;
