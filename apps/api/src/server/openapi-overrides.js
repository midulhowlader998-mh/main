/**
 * Real request/response body schemas for the core routes (Wave 22 Dev5).
 *
 * Every field, type, bound and required flag below was read out of the
 * handler + service + validation code that actually runs — nothing is
 * guessed from the route name:
 *   auth     modules/identity/routes.ts (body picks + status + body
 *            shape), service.ts (register/login/MFA/step-up returns),
 *            validation.ts (email/handle/password/terms bounds),
 *            types.ts DEFAULT_IDENTITY_CONFIG (age 18-60, terms "v1").
 *   tenant   modules/tenant/routes.ts, service.ts createTenant /
 *            switchContext, types.ts TENANT_KINDS / TenantView /
 *            TenantContext, slug.ts normalizeSlug (3-40, reserved).
 *   wallet   modules/wallet/routes.ts payout-destination handlers,
 *            service.ts add/list/verify/reject/disablePayoutDestination,
 *            types.ts PayoutDestination, money.ts assertId (<=128).
 *
 * Honesty rules, same as openapi.js: where the server coerces instead
 * of rejecting (locale, rememberMe, deviceLabel) or answers a
 * malformed credential with the generic AUTH_INVALID (login), the
 * schema says so in the description instead of claiming a validation
 * error that never happens. Unknown body fields are ignored by these
 * handlers (they pick named fields), so request schemas do not claim
 * additionalProperties: false; response `data` shapes are exact and do.
 *
 * A key naming a route that no longer exists fails generation loudly
 * (buildOpenApiDocument stale-override check), so renaming a core
 * route cannot leave stale schema behind silently.
 */

const jsonBody = (schema, description) => ({
  required: true,
  ...(description ? { description } : {}),
  content: { "application/json": { schema } },
});

/** Exact success response: the proven envelope with a typed `data`. */
const ok = (description, dataSchema, extra = {}) => ({
  description,
  ...extra,
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["data", "requestId"],
        properties: {
          data: dataSchema,
          requestId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
    },
  },
});

/** Error response in the proven envelope, naming the real codes. */
const err = (description) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } },
  },
});

const str = (extra = {}) => ({ type: "string", ...extra });
const obj = (required, properties) => ({
  type: "object",
  required,
  properties,
  additionalProperties: false,
});

// ---- auth ---------------------------------------------------------------

const registerRequest = {
  type: "object",
  required: [
    "email", "handle", "displayName", "password",
    "dateOfBirth", "termsAccepted", "termsVersion",
  ],
  properties: {
    email: str({
      format: "email", maxLength: 254,
      description:
        "Trimmed and lowercased server-side; local part <= 64 chars, " +
        "domain must contain a dot. A duplicate email/phone answers " +
        "the same 202 acceptance as a fresh registration.",
    }),
    phone: str({
      pattern: "^\\+[1-9]\\d{7,14}$",
      description:
        "Optional. Spaces, parentheses and hyphens are stripped " +
        "before the E.164-shape check.",
    }),
    handle: str({
      pattern: "^[a-z][a-z0-9_]{2,29}$",
      description:
        "Trimmed and lowercased first; reserved names and look-alikes " +
        "are refused (HANDLE_RESERVED), a taken handle is HANDLE_TAKEN.",
    }),
    displayName: str({ minLength: 1, maxLength: 80, description: "Trimmed; 1-80 chars." }),
    password: str({
      format: "password", minLength: 10, maxLength: 128,
      description:
        "10-128 chars; known-weak, single-repeated-char, and " +
        "passwords containing the email local part or handle are refused.",
    }),
    dateOfBirth: str({
      format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Age must be 18-60 at registration (default config), else AGE_NOT_ELIGIBLE.",
    }),
    locale: str({
      description:
        "Optional. Only the literal \"en\" selects English; every " +
        "other value (including absent) is coerced to \"bn\", never an error.",
    }),
    termsAccepted: {
      const: true,
      description: "Must be literal true; anything else is a validation error on this field.",
    },
    termsVersion: str({
      minLength: 1, maxLength: 64,
      description:
        "Version of the terms accepted; must be a version the server " +
        "currently accepts (terms registry; today the placeholder " +
        "\"v1\"), else refused. Stored on the account as the consent record.",
    }),
  },
};

const acceptanceData = obj(
  ["accepted", "emailVerified", "verificationDelivery"],
  {
    accepted: { const: true },
    emailVerified: { const: false },
    verificationDelivery: {
      type: "string",
      enum: ["queued", "not_configured", "failed", "accepted"],
      description:
        "Honest mail state: \"queued\" only when a real mailer accepted " +
        "the verification mail; never a fabricated success.",
    },
  },
);

const registerOverride = {
  summary: "Register an account (202 acceptance; email verification follows)",
  requestBody: jsonBody(registerRequest,
    "Unknown fields are ignored. The response is identical for a fresh " +
    "and a duplicate email/phone, so it cannot reveal existing accounts."),
  responses: {
    "202": ok("Registration accepted; account is pending email verification.", acceptanceData),
    "409": err("409 HANDLE_TAKEN — the handle is already taken (a duplicate email/phone is never a 409; it gets the same 202)."),
    "422": err("422 AGE_NOT_ELIGIBLE (outside 18-60) or HANDLE_RESERVED (reserved/look-alike handle)."),
  },
};

const passwordField = str({
  format: "password",
  description: "Current account password. A wrong or malformed value is the generic AUTH_INVALID.",
});
const totpField = str({
  pattern: "^[0-9]{6}$",
  description: "6-digit TOTP code (whitespace stripped; ±1 step skew, replay refused).",
});
const backupCodeField = str({
  description: "Single-use backup code (case/separator-insensitive; consumed on use).",
});

// ---- tenant -------------------------------------------------------------

const tenantView = obj(
  ["id", "slug", "kind", "status", "settings", "memberCount", "maxMembers", "createdAt"],
  {
    id: str(),
    slug: str({ pattern: "^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$" }),
    kind: {
      type: "string",
      enum: [
        "kindergarten", "primary_school", "school", "college",
        "school_and_college", "madrasa", "university", "polytechnic",
        "coaching", "shop", "creator_space", "custom",
      ],
    },
    status: {
      type: "string",
      enum: ["draft", "pending_review", "active", "suspended", "closed"],
      description: "A new tenant is \"draft\" until platform review activates it.",
    },
    settings: obj(["displayName", "brandColor", "locale", "timezone"], {
      displayName: str(),
      brandColor: str({ pattern: "^#[0-9a-fA-F]{6}$" }),
      locale: { type: "string", enum: ["bn", "en"] },
      timezone: str({ description: "IANA timezone name." }),
    }),
    memberCount: { type: "integer", minimum: 0 },
    maxMembers: { type: "integer", minimum: 1, description: "Plan property; a client-sent maxMembers is refused, not honoured." },
    createdAt: str({ format: "date-time" }),
  },
);

// ---- wallet payout destinations -----------------------------------------

const payoutDestination = obj(
  ["id", "tenantId", "ownerAccountId", "destinationRef", "label", "last4",
   "status", "verificationRef", "rejectionReason", "verifiedBy",
   "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    ownerAccountId: str(),
    destinationRef: str({
      maxLength: 128,
      description: "Masked/tokenised descriptor only — never a raw account number.",
    }),
    label: { type: ["string", "null"], maxLength: 80 },
    last4: { type: ["string", "null"], pattern: "^[0-9]{2,4}$" },
    status: {
      type: "string",
      enum: ["pending_verification", "verified", "rejected", "disabled"],
      description:
        "Server state only: a body flag claiming verification is " +
        "ignored; only platform ops can move pending_verification to verified.",
    },
    verificationRef: { type: ["string", "null"] },
    rejectionReason: { type: ["string", "null"], maxLength: 500 },
    verifiedBy: { type: ["string", "null"] },
    createdAt: str({ format: "date-time" }),
    updatedAt: str({ format: "date-time" }),
  },
);

const destinationIdField = str({
  maxLength: 128,
  description: "Masked/tokenised payout descriptor (assertId: non-empty, <= 128 chars).",
});

export const CORE_SCHEMA_OVERRIDES = Object.freeze({
  "POST /api/v1/auth/register": registerOverride,
  "POST /api/v1/identity/accounts": registerOverride,

  "POST /api/v1/auth/login": {
    summary: "Log in (session cookie issued; token never in the body)",
    requestBody: jsonBody({
      type: "object",
      required: ["email", "password"],
      properties: {
        email: str({
          format: "email", maxLength: 254,
          description:
            "A malformed email takes the same dummy-verify path as an " +
            "unknown one: the answer is the generic AUTH_INVALID, " +
            "never a field validation error.",
        }),
        password: str({
          format: "password",
          description:
            "Empty or over-128-char passwords count as a wrong " +
            "password (AUTH_INVALID), not a validation error.",
        }),
        deviceLabel: str({
          description:
            "Optional; non-string values become \"unknown\". Trimmed, " +
            "control-stripped and bounded server-side before storing.",
        }),
        rememberMe: {
          type: "boolean",
          description:
            "Only literal true extends the session; every other " +
            "value means do not remember, never an error.",
        },
      },
    }),
    responses: {
      "200": ok(
        "Logged in. The session token travels only in the HttpOnly " +
        "session cookie (Set-Cookie), never in this body.",
        obj(["accountId", "emailVerified", "expiresAt"], {
          accountId: str(),
          emailVerified: {
            type: "boolean",
            description: "Explicit: a pending-verification login is never shown as verified.",
          },
          expiresAt: str({ format: "date-time", description: "Stored session expiry; cookie Max-Age states the same lifetime." }),
        }),
        {
          headers: {
            "Set-Cookie": {
              description: "HttpOnly session cookie (and trusted-device cookie when issued).",
              schema: { type: "string" },
            },
          },
        },
      ),
      "401": err("401 AUTH_INVALID — email or password incorrect (malformed email and empty/over-long password answer identically, with no field detail)."),
      "403": err("403 ACCOUNT_CLOSED — only after the password matched; never an existence oracle."),
      "429": err("429 LOGIN_LOCKED (too many failed attempts; no lockedUntil detail) or RATE_LIMITED."),
    },
  },

  "POST /api/v1/auth/step-up": {
    summary: "Step-up re-proof for sensitive operations (stamps this session)",
    requestBody: jsonBody({
      type: "object",
      description: "Exactly one proof field; zero or more than one is a validation error on `proof`.",
      properties: {
        password: passwordField,
        totpCode: totpField,
        backupCode: backupCodeField,
      },
      oneOf: [
        { required: ["password"], not: { anyOf: [{ required: ["totpCode"] }, { required: ["backupCode"] }] } },
        { required: ["totpCode"], not: { anyOf: [{ required: ["password"] }, { required: ["backupCode"] }] } },
        { required: ["backupCode"], not: { anyOf: [{ required: ["password"] }, { required: ["totpCode"] }] } },
      ],
    }),
    responses: {
      "200": ok("Session stamped step-up-verified; money routes read the stamp server-side.",
        obj(["stepUpVerifiedAt", "method"], {
          stepUpVerifiedAt: str({ format: "date-time" }),
          method: { type: "string", enum: ["password", "totp", "backup_code"] },
        })),
      "401": err("401 AUTH_INVALID (wrong password/TOTP), MFA_REQUIRED (TOTP proof but MFA not active), BACKUP_CODE_USED (invalid/spent backup code), or SESSION_REVOKED."),
    },
  },

  "GET /api/v1/auth/mfa": {
    summary: "MFA status for the signed-in account",
    responses: {
      "200": ok("MFA enrollment state.", obj(["enabled", "pending", "confirmedAt"], {
        enabled: { type: "boolean", description: "An active TOTP credential exists." },
        pending: { type: "boolean", description: "Enrollment started but not yet confirmed." },
        confirmedAt: { type: ["string", "null"], format: "date-time" },
      })),
    },
  },

  "POST /api/v1/auth/mfa/enroll": {
    summary: "Begin TOTP MFA enrollment (password re-proof; secret shown once)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: { password: passwordField },
    }),
    responses: {
      "201": ok("Pending enrollment created; confirm with a TOTP code to activate.",
        obj(["secret", "otpauthUri", "status"], {
          secret: str({ description: "Base32 TOTP secret, returned exactly once; stored encrypted." }),
          otpauthUri: str({ description: "otpauth://totp URI (SHA1, 6 digits, 30s period) for authenticator apps." }),
          status: { const: "pending" },
        })),
      "400": err("400 VALIDATION_ERROR — MFA already enabled (field mfa, reason already_enabled)."),
      "401": err("401 AUTH_INVALID — password re-proof failed; or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/auth/mfa/confirm": {
    summary: "Confirm TOTP enrollment (activates MFA, stamps step-up)",
    requestBody: jsonBody({
      type: "object",
      required: ["code"],
      properties: { code: totpField },
    }),
    responses: {
      "200": ok("MFA active.", obj(["enabled"], { enabled: { const: true } })),
      "401": err("401 AUTH_INVALID (wrong TOTP code), MFA_REQUIRED (no pending enrollment), or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/auth/mfa/disable": {
    summary: "Disable MFA (password plus second factor when active)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: {
        password: passwordField,
        code: str({
          description:
            "Required when MFA is active: a TOTP code or a single-use " +
            "backup code. A stolen password alone cannot strip MFA.",
        }),
      },
    }),
    responses: {
      "200": ok("MFA disabled (also the answer when none was enrolled).",
        obj(["enabled"], { enabled: { const: false } })),
      "401": err("401 AUTH_INVALID (password re-proof failed) or MFA_REQUIRED (active MFA but no valid second factor)."),
    },
  },

  "POST /api/v1/auth/backup-codes": {
    summary: "Issue 10 single-use MFA backup codes (shown once, hashes stored)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: { password: passwordField },
    }, "Replaces any previously issued backup codes."),
    responses: {
      "201": ok("Fresh backup codes; plaintext is shown exactly once.",
        obj(["codes"], {
          codes: { type: "array", items: str(), minItems: 10, maxItems: 10 },
        })),
      "401": err("401 AUTH_INVALID — password re-proof failed; or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/tenants": {
    summary: "Create a tenant (draft; creator becomes owner, session binds to it)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "kind", "displayName"],
      properties: {
        slug: str({
          minLength: 3, maxLength: 40,
          pattern: "^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$",
          description:
            "Subdomain label: trimmed/lowercased, 3-40 chars, no " +
            "double hyphen; reserved system names and look-alikes are " +
            "refused (NAME_RESERVED), a taken slug is SUBDOMAIN_TAKEN.",
        }),
        kind: tenantView.properties.kind,
        displayName: str({ minLength: 1, maxLength: 120, description: "Trimmed; non-blank, <= 120 chars." }),
        locale: str({
          description: "Optional. Only literal \"en\" selects English; anything else coerces to \"bn\".",
        }),
        timezone: str({
          description:
            "Optional IANA timezone; absent/empty defaults to " +
            "\"Asia/Dhaka\", an unknown name is SETTINGS_INVALID.",
        }),
      },
    }, "A client-sent maxMembers is refused loudly: the member cap is a plan property."),
    responses: {
      "201": ok("Draft tenant created; public site stays draft until review.", tenantView),
      "409": err("409 SUBDOMAIN_TAKEN — the slug is already claimed."),
      "422": err("422 NAME_RESERVED (reserved/look-alike slug), SETTINGS_INVALID (unknown timezone), or QUOTA_EXCEEDED (tenant creation cap)."),
    },
  },

  "POST /api/v1/tenants/context": {
    summary: "Switch the session's bound tenant context (membership revalidated)",
    requestBody: jsonBody({
      type: "object",
      required: ["tenantId"],
      properties: {
        tenantId: str({
          description:
            "Tenant to enter. Non-members and unknown ids answer the " +
            "same CONTEXT_MISMATCH; a suspended tenant is TENANT_SUSPENDED.",
        }),
      },
    }),
    responses: {
      "200": ok("Context bound server-side to this session; permissions re-derived.",
        obj(["tenantId", "slug", "accountId", "role", "permissions"], {
          tenantId: str(),
          slug: str(),
          accountId: str(),
          role: { type: "string", enum: ["owner", "admin", "manager", "member", "viewer"] },
          permissions: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "tenant:read", "tenant:settings", "tenant:members:read",
                "tenant:members:manage", "tenant:roles:manage",
                "tenant:export", "tenant:close",
              ],
            },
          },
        })),
      "403": err("403 CONTEXT_MISMATCH (not a member, unknown or closed tenant — indistinguishable) or TENANT_SUSPENDED."),
    },
  },

  "POST /api/v1/wallet/payout-destinations": {
    summary: "Register a payout destination for ops verification (fresh step-up required)",
    requestBody: jsonBody({
      type: "object",
      required: ["destinationRef"],
      properties: {
        destinationRef: destinationIdField,
        label: { type: ["string", "null"], maxLength: 128, description: "Optional owner label (input <= 128 chars); stored truncated to 80." },
        last4: { type: ["string", "null"], pattern: "^[0-9]{2,4}$", description: "Optional 2-4 digit tail for display." },
      },
    }, "Status is server state: any verified flag in the body is ignored."),
    responses: {
      "201": ok("Destination registered as pending_verification; unusable for payouts until ops verify it.",
        payoutDestination),
      "403": err("403 STEP_UP_REQUIRED (no fresh step-up stamp on the session) or FORBIDDEN (missing wallet write grant)."),
    },
  },

  "GET /api/v1/wallet/payout-destinations": {
    summary: "List payout destinations (own; ops see the tenant's)",
    responses: {
      "200": ok("Destinations in creation order.",
        obj(["destinations"], {
          destinations: { type: "array", items: payoutDestination },
        })),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/verify": {
    summary: "Ops: verify a payout destination's ownership (never one's own)",
    requestBody: jsonBody({
      type: "object",
      required: ["verificationRef"],
      properties: {
        verificationRef: str({
          maxLength: 128,
          description: "Evidence reference for the out-of-band ownership check (provider name-match / micro-deposit).",
        }),
      },
    }),
    responses: {
      "200": ok("Destination verified and usable for payouts.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, wrong tenant, or a status that no longer allows this transition (details carry the field/status)."),
      "403": err("403 FORBIDDEN — missing ops/write grant, or ops acting on their own destination."),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/reject": {
    summary: "Ops: reject a pending payout destination",
    requestBody: jsonBody({
      type: "object",
      required: ["reason"],
      properties: {
        reason: str({ maxLength: 128, description: "Rejection reason (stored truncated to 500; input bound is 128)." }),
      },
    }),
    responses: {
      "200": ok("Destination rejected.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, wrong tenant, or a status that no longer allows this transition (details carry the field/status)."),
      "403": err("403 FORBIDDEN — missing ops/write grant, or ops acting on their own destination."),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/disable": {
    summary: "Disable a payout destination (owner or ops; no body fields read)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; an empty JSON object (or empty body) is the whole request."),
    responses: {
      "200": ok("Destination disabled; it can no longer satisfy a payout.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, another owner's destination (indistinguishable), or already disabled."),
    },
  },
});
