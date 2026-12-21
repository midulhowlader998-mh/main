/**
 * Tenant module errors. Codes come from developer-docs volume 01,
 * chapters 3 (Roles), 7 (Multi-tenancy) and 8 (Domains/Subdomains).
 */
export type TenantErrorCode =
  | "UNAUTHENTICATED"
  | "VALIDATION_ERROR"
  | "MODULE_DISABLED"
  | "TENANT_NOT_FOUND"
  | "TENANT_ACCESS_DENIED"
  | "SETTINGS_INVALID"
  | "MEMBER_DUPLICATE"
  | "MEMBER_NOT_FOUND"
  | "CONTEXT_MISMATCH"
  | "QUOTA_EXCEEDED"
  | "TENANT_SUSPENDED"
  | "EXPORT_BLOCKED"
  | "SUBDOMAIN_TAKEN"
  | "NAME_RESERVED"
  | "HOST_NOT_FOUND"
  | "PERMISSION_DENIED"
  | "ASSIGNMENT_CONFLICT"
  | "ESCALATION_BLOCKED"
  | "INVALID_TRANSITION"
  | "LAST_OWNER"
  | "INVITE_NOT_FOUND"
  | "INVITE_INVALID";

const CATALOG: Record<TenantErrorCode, { status: number; en: string; bn: string }> = {
  UNAUTHENTICATED: { status: 401, en: "Please sign in first.", bn: "প্রথমে লগইন করতে হবে।" },
  VALIDATION_ERROR: { status: 400, en: "The request data is invalid.", bn: "অনুরোধের তথ্য সঠিক নয়।" },
  MODULE_DISABLED: { status: 503, en: "This service is temporarily disabled.", bn: "এই সেবা সাময়িকভাবে বন্ধ আছে।" },
  TENANT_NOT_FOUND: { status: 404, en: "Tenant not found.", bn: "প্রতিষ্ঠান পাওয়া যায়নি।" },
  TENANT_ACCESS_DENIED: { status: 403, en: "Access to this tenant is denied.", bn: "এই প্রতিষ্ঠানে প্রবেশের অনুমতি নেই।" },
  SETTINGS_INVALID: { status: 422, en: "These settings are invalid.", bn: "এই সেটিংস সঠিক নয়।" },
  MEMBER_DUPLICATE: { status: 409, en: "This account is already a member.", bn: "এই অ্যাকাউন্ট ইতিমধ্যে সদস্য।" },
  MEMBER_NOT_FOUND: { status: 404, en: "Member not found.", bn: "সদস্য পাওয়া যায়নি।" },
  CONTEXT_MISMATCH: { status: 403, en: "You cannot enter this tenant context.", bn: "এই প্রতিষ্ঠানের প্রসঙ্গে ঢোকা যাবে না।" },
  QUOTA_EXCEEDED: { status: 422, en: "Plan limit reached. Upgrade to add more.", bn: "পরিকল্পনার সীমা শেষ। আরও যোগ করতে আপগ্রেড করুন।" },
  TENANT_SUSPENDED: { status: 403, en: "This tenant is suspended. Its data is preserved.", bn: "এই প্রতিষ্ঠান স্থগিত আছে। তথ্য সংরক্ষিত আছে।" },
  EXPORT_BLOCKED: { status: 403, en: "Export is blocked for this account.", bn: "এই অ্যাকাউন্টের জন্য রপ্তানি আটকানো হয়েছে।" },
  SUBDOMAIN_TAKEN: { status: 409, en: "This subdomain is already taken.", bn: "এই সাবডোমেইন ইতিমধ্যে নেওয়া হয়েছে।" },
  NAME_RESERVED: { status: 422, en: "This name is reserved or too similar to a reserved name.", bn: "এই নাম সংরক্ষিত, অথবা সংরক্ষিত নামের খুব কাছাকাছি।" },
  HOST_NOT_FOUND: { status: 404, en: "Unknown host.", bn: "অজানা হোস্ট।" },
  PERMISSION_DENIED: { status: 403, en: "You do not have permission for this action.", bn: "এই কাজের অনুমতি আপনার নেই।" },
  ASSIGNMENT_CONFLICT: { status: 409, en: "This role assignment conflicts with the current state.", bn: "এই ভূমিকা বরাদ্দ বর্তমান অবস্থার সঙ্গে মেলে না।" },
  ESCALATION_BLOCKED: { status: 403, en: "You cannot grant more access than you hold.", bn: "নিজের অধিকারের বেশি অধিকার দেওয়া যাবে না।" },
  INVALID_TRANSITION: { status: 409, en: "This status change is not allowed.", bn: "এই অবস্থা-বদল অনুমোদিত নয়।" },
  INVITE_NOT_FOUND: { status: 404, en: "Invitation not found.", bn: "আমন্ত্রণ পাওয়া যায়নি।" },
  INVITE_INVALID: { status: 409, en: "This invitation is no longer valid.", bn: "এই আমন্ত্রণ আর বৈধ নয়।" },
  LAST_OWNER: { status: 409, en: "The last owner cannot be removed or demoted.", bn: "শেষ মালিককে অপসারণ বা পদাবনত করা যাবে না।" },
};

export class TenantError extends Error {
  readonly code: TenantErrorCode;
  readonly status: number;
  readonly messageBn: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: TenantErrorCode, details?: Record<string, unknown>) {
    const entry = CATALOG[code];
    super(entry.en);
    this.name = "TenantError";
    this.code = code;
    this.status = entry.status;
    this.messageBn = entry.bn;
    this.details = details;
  }

  toBody(requestId: string): {
    error: {
      code: TenantErrorCode;
      message: { en: string; bn: string };
      details: Record<string, unknown> | undefined;
    };
    requestId: string;
  } {
    return {
      error: {
        code: this.code,
        message: { en: this.message, bn: this.messageBn },
        details: this.details,
      },
      requestId,
    };
  }
}
