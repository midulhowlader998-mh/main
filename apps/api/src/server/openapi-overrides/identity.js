/**
 * identity core-route OpenAPI schema overrides (12 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  arr,
  bool,
  dateTime,
  enumOf,
  err,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  str,
} from "./helpers.js";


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

const registerAcceptanceData = obj(
  ["accepted", "emailVerified", "verificationDelivery", "terms"],
  {
    accepted: { const: true },
    emailVerified: { const: false },
    verificationDelivery: acceptanceData.properties.verificationDelivery,
    terms: obj(["version", "placeholder", "consentKind", "contentHash"], {
      version: str({ minLength: 1, maxLength: 64 }),
      placeholder: { type: "boolean" },
      consentKind: {
        type: "string",
        enum: ["placeholder-consent", "terms-consent"],
        description:
          "\"placeholder-consent\" while no approved legal text is " +
          "published for the version; \"terms-consent\" only for a " +
          "hash-pinned published version.",
      },
      contentHash: {
        type: ["string", "null"],
        pattern: "^sha256:[0-9a-f]{64}$",
        description: "SHA-256 pin of the consented text; null while placeholder.",
      },
    }),
  },
);

const registerOverride = {
  summary: "Register an account (202 acceptance; email verification follows)",
  requestBody: jsonBody(registerRequest,
    "Unknown fields are ignored. The response is identical for a fresh " +
    "and a duplicate email/phone, so it cannot reveal existing accounts."),
  responses: {
    "202": ok(
      "Registration accepted; account is pending email verification. " +
      "terms names the consent presented: while the effective version " +
      "is a placeholder it is placeholder-consent with contentHash " +
      "null, never consent to published legal text (SEC-36).",
      registerAcceptanceData),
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
const termsVersionView = obj(
  ["version", "status", "contentRef", "contentHash",
   "contentVerified", "placeholder", "effectiveFrom", "acceptedUntil",
   "retiredAt", "consentKind"],
  {
    version: str({ minLength: 1, maxLength: 64 }),
    status: enumOf(["draft", "effective", "retired"]),
    contentRef: nullableStr(),
    contentHash: {
      type: ["string", "null"], pattern: "^sha256:[0-9a-f]{64}$",
      description: "Canonical hash pin; null while placeholder.",
    },
    contentVerified: bool(),
    placeholder: bool({
      description:
        "True means no approved legal text is attached (the " +
        "seeded v1); consent to it is placeholder-consent, never " +
        "dressed as consent to published terms.",
    }),
    effectiveFrom: nullableDateTime(),
    acceptedUntil: nullableDateTime(),
    registeredAt: dateTime(),
    retiredAt: nullableDateTime(),
    consentKind: enumOf(["placeholder-consent", "terms-consent"]),
  },
);
const termsReadinessView = {
  type: ["object", "null"],
  required: ["ok", "state", "version", "placeholder", "consentKind",
    "contentRef", "contentHash", "reason"],
  properties: {
    ok: bool(),
    state: enumOf(["none_effective", "placeholder", "unverified",
      "effective"]),
    version: nullableStr(),
    placeholder: bool(),
    consentKind: enumOf(["placeholder-consent", "terms-consent"]),
    contentRef: nullableStr(),
    contentHash: {
      type: ["string", "null"], pattern: "^sha256:[0-9a-f]{64}$",
    },
    reason: nullableStr(),
  },
  additionalProperties: false,
};



export const IDENTITY_OVERRIDES = Object.freeze({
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

  "GET /api/v1/identity/terms/versions": {
    summary: "List terms versions, current and readiness (audit)",
    responses: {
      "200": ok("Every registered version with its consent " +
        "kind; readiness fails while the effective version is " +
        "a placeholder with no approved legal text.",
        obj(["versions", "current", "acceptedVersions",
          "readiness"], {
          versions: arr(termsVersionView),
          current: {
            oneOf: [{ type: "null" }, termsVersionView],
          },
          acceptedVersions: arr(str()),
          readiness: termsReadinessView,
        })),
      "403": err("403 PERMISSION_DENIED — platform.audit.read required."),
      "503": err("503 MODULE_DISABLED — no terms registry wired."),
    },
  },

  "POST /api/v1/identity/terms/versions": {
    summary: "Register a real terms version as draft (terms admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["version", "contentRef", "contentHash"],
      properties: {
        version: str({
          minLength: 1, maxLength: 64,
          description:
            "Non-blank, no whitespace/control characters. " +
            "Versions are immutable: an existing version " +
            "(including the placeholder v1) can never be " +
            "re-registered or edited into a real one.",
        }),
        contentRef: str({
          minLength: 1, maxLength: 500,
          description:
            "Where the approved text lives (URL/document id). " +
            "Required: a placeholder cannot be created here.",
        }),
        contentHash: str({
          minLength: 1, maxLength: 100,
          pattern: "^(sha256:)?[0-9a-fA-F]{64}$",
          description:
            "SHA-256 of the approved text, bare hex or " +
            "sha256:-prefixed; stored canonical lowercase " +
            "sha256:<hex>.",
        }),
        content: {
          type: ["string", "null"], minLength: 1,
          description:
            "Optional approved text, hashed to verify against " +
            "contentHash and never stored. Absent/null leaves " +
            "the version unverified until it is made effective " +
            "with content.",
        },
        effectiveFrom: {
          type: ["string", "null"], maxLength: 64,
          description:
            "Optional Date.parse-able instant recorded on the " +
            "draft; absent/null means none.",
        },
        placeholder: {
          const: false,
          description:
            "Absent or literal false only; anything else is " +
            "400 VALIDATION_ERROR.",
        },
      },
    }),
    responses: {
      "201": ok("The draft version (placeholder:false, " +
        "consentKind terms-consent).", termsVersionView),
      "400": err("400 VALIDATION_ERROR — field shape, or registry refusal kept in details.reason (TERMS_*)."),
      "403": err("403 PERMISSION_DENIED — platform.terms.manage required."),
      "409": err("409 TERMS_CONFLICT — version already registered."),
      "422": err("422 TERMS_CONTENT_REJECTED — supplied content does not hash to contentHash; nothing registers."),
      "503": err("503 MODULE_DISABLED — no terms registry wired."),
    },
  },

  "POST /api/v1/identity/terms/versions/:version/effective": {
    summary: "Make a terms version effective (terms admin)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        content: {
          type: ["string", "null"], minLength: 1,
          description:
            "Approved text to verify against the pinned hash; " +
            "required unless the version already verified at " +
            "registration. For a placeholder version any " +
            "content is refused.",
        },
        acceptPreviousUntil: {
          type: ["string", "null"], maxLength: 64,
          description:
            "Grace window keeping the retired previous version " +
            "acceptable for consent until this instant. Refused " +
            "when the previous version is a placeholder and " +
            "this one is real — placeholder consent stops the " +
            "moment real terms land.",
        },
        effectiveFrom: {
          type: ["string", "null"], maxLength: 64,
          description:
            "Effective instant; absent/null means now. The " +
            "previous effective version retires at the same " +
            "instant.",
        },
      },
    }, "Hash mismatch or unverified content refuses and " +
       "changes nothing — the previous version stays effective. " +
       "Making the already-effective version effective again " +
       "succeeds and restamps effectiveFrom."),
    responses: {
      "200": ok("The now-effective version with current/" +
        "accepted/readiness status.",
        obj(["version", "current", "acceptedVersions",
          "readiness"], {
          version: termsVersionView,
          current: {
            oneOf: [{ type: "null" }, termsVersionView],
          },
          acceptedVersions: arr(str()),
          readiness: termsReadinessView,
        })),
      "400": err("400 VALIDATION_ERROR — field shape, or registry refusal in details.reason (TERMS_*)."),
      "403": err("403 PERMISSION_DENIED — platform.terms.manage required."),
      "404": err("404 TERMS_NOT_FOUND — version not registered."),
      "409": err("409 TERMS_CONFLICT — retired version, or placeholder grace refused."),
      "422": err("422 TERMS_CONTENT_REJECTED — content unverified or hash mismatch."),
      "503": err("503 MODULE_DISABLED — no terms registry wired."),
    },
  },

});
