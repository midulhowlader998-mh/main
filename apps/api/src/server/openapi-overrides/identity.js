/**
 * identity core-route OpenAPI schema overrides (20 operations;
 * steps 201-205 added the 8 identity-verification operations;
 * steps 21-25 documented the 2 password-recovery operations, whose
 * handlers now run through the recovery hardening layer; steps
 * 16-20 added the 6 passkey operations).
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
  int,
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



// ---- passkey (steps 16-20) ----------------------------------------------
// WebAuthn ceremonies. The credential object is the browser's
// PublicKeyCredential JSON form (base64url fields); the server reads
// it field-by-field and stores only the COSE public key — the
// private key and biometric data never reach the server. Without
// WEBAUTHN_RP_ID/WEBAUTHN_RP_NAME/WEBAUTHN_ORIGINS every route
// answers 503 MODULE_DISABLED (details.reason "not_configured").

const passkeyView = obj(
  ["id", "label", "createdAt", "lastUsedAt", "transports",
    "backedUp", "cloneSuspected"],
  {
    id: str({ description: "Server row id; the only id list views show." }),
    label: str({ maxLength: 120 }),
    createdAt: dateTime(),
    lastUsedAt: nullableDateTime(),
    transports: arr(enumOf(
      ["usb", "nfc", "ble", "internal", "hybrid", "smart-card"])),
    backedUp: bool({
      description: "True when the credential is synced/backed up.",
    }),
    cloneSuspected: bool({
      description:
        "True when a sign-counter regression was seen; revoke it.",
    }),
  },
);

const passkeyCredentialField = {
  type: "object",
  description:
    "navigator.credentials.create()/get() result in JSON form: " +
    "{ id, rawId, type: \"public-key\", response: { clientDataJSON, " +
    "attestationObject | authenticatorData + signature + " +
    "userHandle?, transports? } }, all binary fields base64url. " +
    "Extra fields are ignored, never stored.",
  required: ["id", "type", "response"],
  properties: {
    id: str({ description: "Credential id, base64url." }),
    rawId: str({ description: "Same credential id, base64url." }),
    type: { const: "public-key" },
    authenticatorAttachment: str(),
    response: {
      type: "object",
      properties: {
        clientDataJSON: str({ description: "Base64url." }),
        attestationObject: str({
          description: "Base64url CBOR (registration only).",
        }),
        authenticatorData: str({
          description: "Base64url (authentication only).",
        }),
        signature: str({ description: "Base64url (authentication only)." }),
        userHandle: {
          type: ["string", "null"],
          description: "Base64url user handle, when the device returns one.",
        },
        transports: arr(str()),
      },
    },
  },
};

const passkeyNotConfigured =
  "503 MODULE_DISABLED — passkey not configured on this server " +
  "(details.reason \"not_configured\"); no options are fabricated.";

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

  "POST /api/v1/auth/recovery": {
    summary: "Request a password-recovery mail (steps 21-25, enumeration-safe)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        email: str({
          format: "email", maxLength: 254,
          description:
            "Known, unknown, closed-account, malformed and " +
            "guard-suppressed addresses all answer the identical " +
            "202 shape; a mail is queued only for a real account " +
            "inside the per-email/IP/token guard budget. The token " +
            "travels only inside the mail, never in this answer.",
        }),
      },
    }, "Declared rate limit: 5/hour per IP, on top of the strict auth bucket and the recovery guard."),
    responses: {
      "202": ok(
        "Accepted. delivery is honest mail state only: \"accepted\" " +
        "when a configured mailer took the intent (or the guard " +
        "suppressed a repeat — indistinguishable by design), " +
        "\"not_configured\" when no mail provider is configured.",
        obj(["accepted", "delivery"], {
          accepted: { const: true },
          delivery: enumOf(["accepted", "not_configured"]),
        })),
      "429": err("429 RATE_LIMITED — declared recovery bucket (5/hour IP) or strict auth bucket."),
      "503": err("503 MODULE_DISABLED — identity recovery kill switch off."),
    },
  },

  "POST /api/v1/auth/recovery/consume": {
    summary: "Consume a recovery token and set a new password (steps 21-25)",
    requestBody: jsonBody({
      type: "object",
      required: ["token", "newPassword"],
      properties: {
        token: str({
          format: "password",
          description:
            "Single-use recovery token from the mail. Unknown, " +
            "expired, spent, superseded and closed-account tokens " +
            "answer the identical detail-free RECOVERY_INVALID.",
        }),
        newPassword: str({
          format: "password", minLength: 10, maxLength: 128,
          description:
            "Same password policy as registration, plus reuse of " +
            "the current or recent passwords is refused. A weak or " +
            "reused password is 400 VALIDATION_ERROR and does NOT " +
            "spend the token.",
        }),
      },
    }, "Declared rate limits: 30/hour per IP and 10/hour per token hash, on top of the strict auth bucket and the recovery guard. On success every session and trusted-device record is revoked and both cookies clear."),
    responses: {
      "200": ok(
        "Password replaced atomically with token spend, session/" +
        "trusted-device revocation, MFA-challenge invalidation " +
        "and audit record. notice is the honest password-changed " +
        "mail state; the reset stands whatever the notice does.",
        obj(["accountId", "revokedSessionCount", "notice"], {
          accountId: str(),
          revokedSessionCount: int({ minimum: 0 }),
          notice: enumOf(["accepted", "not_configured", "failed"]),
        }),
        {
          headers: {
            "Set-Cookie": {
              description: "Session and trusted-device cookies cleared.",
              schema: { type: "string" },
            },
          },
        }),
      "400": err("400 RECOVERY_INVALID (uniform, detail-free) or VALIDATION_ERROR (weak/reused newPassword; token unspent)."),
      "429": err("429 RATE_LIMITED — declared consume buckets (30/hour IP, 10/hour token hash) or strict auth bucket."),
      "503": err("503 MODULE_DISABLED — identity recovery kill switch off."),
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

  "POST /api/v1/auth/passkey/register/options": {
    summary: "Begin passkey registration (authenticated, fresh step-up)",
    requestBody: jsonBody(
      { type: "object", properties: {} },
      "No body fields are read. Declared rate limits: 30/hour per IP " +
      "and 20/hour per account, on top of the strict auth bucket. " +
      "Cookie-authenticated write: x-csrf-token required."),
    responses: {
      "200": ok(
        "PublicKeyCredentialCreationOptions JSON for " +
        "navigator.credentials.create(). rp.id comes from server " +
        "config, never the Host header; user.name/displayName are " +
        "the account handle, never the email; only ES256 (-7) and " +
        "EdDSA (-8) are offered; resident key and user verification " +
        "are required. The challenge is single-use and expires.",
        obj(["rp", "user", "challenge", "pubKeyCredParams", "timeout",
          "excludeCredentials", "authenticatorSelection", "attestation"], {
          rp: obj(["id", "name"], { id: str(), name: str() }),
          user: obj(["id", "name", "displayName"], {
            id: str({ description: "Random per-account user handle, base64url." }),
            name: str(), displayName: str(),
          }),
          challenge: str({ description: "Base64url, single-use." }),
          pubKeyCredParams: arr(obj(["type", "alg"], {
            type: { const: "public-key" },
            alg: { type: "integer", enum: [-7, -8] },
          })),
          timeout: int({ minimum: 1 }),
          excludeCredentials: arr({
            type: "object",
            required: ["type", "id"],
            properties: {
              type: { const: "public-key" },
              id: str({ description: "Own live credential id, base64url." }),
              transports: arr(str()),
            },
          }),
          authenticatorSelection: obj(
            ["residentKey", "requireResidentKey", "userVerification"], {
              residentKey: { const: "required" },
              requireResidentKey: { const: true },
              userVerification: { const: "required" },
            }),
          attestation: { const: "none" },
        })),
      "400": err("400 VALIDATION_ERROR — live passkey limit reached (details.reason \"limit_reached\"); revoke one first."),
      "401": err("401 UNAUTHENTICATED, or MFA_REQUIRED (details.reason \"step_up_required\") when the session step-up stamp is stale — POST /api/v1/auth/step-up first."),
      "403": err("403 CSRF_FORBIDDEN — missing/invalid x-csrf-token or disallowed Origin."),
      "429": err("429 RATE_LIMITED — declared register-options buckets or strict auth bucket."),
      "503": err(passkeyNotConfigured + " Also MODULE_DISABLED when the identity kill switch freezes mutations."),
    },
  },

  "POST /api/v1/auth/passkey/register/verify": {
    summary: "Finish passkey registration (authenticated, fresh step-up)",
    requestBody: jsonBody({
      type: "object",
      required: ["credential"],
      properties: {
        credential: passkeyCredentialField,
        label: str({
          maxLength: 120,
          description:
            "Device name shown in the passkey list; control-stripped " +
            "and bounded server-side, empty becomes \"unknown\".",
        }),
      },
    }, "Declared rate limits: 30/hour per IP and 20/hour per " +
       "account. Cookie-authenticated write: x-csrf-token required. " +
       "An extractable challenge is spent before judging, so a " +
       "failed ceremony cannot be retried on the same challenge."),
    responses: {
      "200": ok("Passkey stored (public key only).",
        obj(["passkey"], { passkey: passkeyView })),
      "400": err("400 VALIDATION_ERROR — live passkey limit reached (details.reason \"limit_reached\")."),
      "401": err("401 PASSKEY_FAILED — one bare generic failure (bad attestation, wrong origin/RP, spent challenge, duplicate credential id whether own, foreign, live or revoked); internal reasons never leave. Or MFA_REQUIRED when step-up is stale."),
      "403": err("403 CSRF_FORBIDDEN — missing/invalid x-csrf-token or disallowed Origin."),
      "429": err("429 RATE_LIMITED — declared register-verify buckets or strict auth bucket."),
      "503": err(passkeyNotConfigured + " Also MODULE_DISABLED when the identity kill switch freezes mutations."),
    },
  },

  "POST /api/v1/auth/passkey/login/options": {
    summary: "Begin usernameless passkey login (public)",
    requestBody: jsonBody(
      { type: "object", properties: {} },
      "No body fields are read; the answer reveals neither account " +
      "nor credential existence. The Origin header must exactly " +
      "match a configured relying-party origin. Declared rate " +
      "limit: 30/15min per IP, on top of the strict auth bucket."),
    responses: {
      "200": ok(
        "PublicKeyCredentialRequestOptions JSON for " +
        "navigator.credentials.get(): discoverable credential, " +
        "user verification required, single-use challenge.",
        obj(["challenge", "rpId", "allowCredentials",
          "userVerification", "timeout"], {
          challenge: str({ description: "Base64url, single-use." }),
          rpId: str(),
          allowCredentials: {
            type: "array", maxItems: 0,
            description: "Always empty: usernameless/discoverable.",
          },
          userVerification: { const: "required" },
          timeout: int({ minimum: 1 }),
        })),
      "403": err("403 CSRF_FORBIDDEN — Origin header missing or not a configured relying-party origin."),
      "429": err("429 RATE_LIMITED — declared login-options bucket or strict auth bucket."),
      "503": err(passkeyNotConfigured),
    },
  },

  "POST /api/v1/auth/passkey/login/verify": {
    summary: "Finish passkey login (public; session cookie issued)",
    requestBody: jsonBody({
      type: "object",
      required: ["credential"],
      properties: {
        credential: passkeyCredentialField,
        deviceLabel: str({
          description:
            "Optional; non-string values become \"unknown\". Bounded " +
            "server-side before storing on the session.",
        }),
        rememberMe: {
          type: "boolean",
          description:
            "Only literal true extends the session; every other " +
            "value means do not remember, never an error.",
        },
      },
    }, "Origin header must exactly match a configured " +
       "relying-party origin. Declared rate limit: 30/15min per IP. " +
       "User verification is mandatory in the assertion, so no " +
       "separate TOTP is demanded on MFA accounts and a password " +
       "lock does not block passkey entry. A session cookie " +
       "presented with the request is revoked on success " +
       "(fixation defence)."),
    responses: {
      "200": ok(
        "Logged in through the existing session path. Tokens travel " +
        "only in HttpOnly cookies (session + trusted device), never " +
        "in this body — same shape as password login.",
        obj(["mfaRequired", "accountId", "emailVerified", "expiresAt"], {
          mfaRequired: { const: false },
          accountId: str(),
          emailVerified: { type: "boolean" },
          expiresAt: str({ format: "date-time" }),
        }),
        {
          headers: {
            "Set-Cookie": {
              description: "HttpOnly session cookie and trusted-device cookie.",
              schema: { type: "string" },
            },
          },
        }),
      "401": err("401 PASSKEY_FAILED — one bare generic failure for unknown/revoked credential, closed account, bad signature, wrong origin/RP, counter regression or spent challenge; the answer never says which."),
      "403": err("403 CSRF_FORBIDDEN — Origin header missing or not a configured relying-party origin."),
      "429": err("429 RATE_LIMITED — declared login-verify bucket or strict auth bucket."),
      "503": err(passkeyNotConfigured),
    },
  },

  "GET /api/v1/auth/passkeys": {
    summary: "List own live passkeys (authenticated)",
    responses: {
      "200": ok(
        "Own live credentials, newest first. Public key, credential " +
        "id, user handle and AAGUID never appear in the view.",
        obj(["passkeys"], { passkeys: arr(passkeyView) })),
      "401": err("401 UNAUTHENTICATED."),
      "429": err("429 RATE_LIMITED — declared list buckets (120/min IP + account)."),
      "503": err(passkeyNotConfigured),
    },
  },

  "DELETE /api/v1/auth/passkeys/:id": {
    summary: "Revoke one own passkey (authenticated, fresh step-up)",
    responses: {
      "200": ok(
        "Revoked. Idempotent for an already-revoked own credential. " +
        "A revoked credential can never sign in or be re-registered; " +
        "create a new passkey instead.",
        obj(["revoked"], { revoked: { const: true } })),
      "401": err("401 PASSKEY_FAILED — foreign and unknown ids answer identically (no existence oracle); or MFA_REQUIRED when step-up is stale."),
      "403": err("403 CSRF_FORBIDDEN — missing/invalid x-csrf-token or disallowed Origin."),
      "429": err("429 RATE_LIMITED — declared revoke buckets (60/hour IP + account)."),
      "503": err(passkeyNotConfigured),
    },
  },

  // ---- steps 201-205 identity verification ----
  // This handler owns POST /identity/verifications; the identity
  // core's level/evidenceRef stub route is retired in wiring.js.
  "POST /api/v1/identity/verifications": {
    summary: "Submit an identity-verification case (human review)",
    requestBody: jsonBody({ type: "object",
      required: ["subjectType", "subjectId", "documents"],
      properties: {
        subjectType: enumOf(["institution", "teacher", "student",
          "guardian", "staff"]),
        subjectId: str({ maxLength: 128,
          description: "Own account unless tenant/platform admin submits for another; institution subjects bind to the actor." }),
        documents: arr({ type: "object", additionalProperties: true,
          description: "documentType (policy-required set), fileRef (never returned), contentType jpeg/png/webp/pdf, sizeBytes 1KB-10MB, checksumSha256, uploadComplete true, fileName, headerHex magic bytes, capturedVia upload|mobile_camera." }),
        idempotencyKey: nullableStr(),
      } }, "Body role/tenant/status/applicantId are ignored; a session tenant context is required."),
    responses: {
      "201": ok("The submitted case (status submitted, policy pinned, document metadata without fileRef), screen and portsBound. Submission never approves anyone.",
        obj(["case", "screen", "portsBound"], {
          case: { type: "object", additionalProperties: true },
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 VALIDATION_FAILED / DOCUMENTS_INCOMPLETE / DOCUMENT_CONTENT_MISMATCH / REASON_REQUIRED."),
      "403": err("403 TENANT_REQUIRED (no bound tenant context) or FORBIDDEN (submitting for another without admin role)."),
      "409": err("409 DUPLICATE_ACTIVE_CASE / IDEMPOTENCY_CONFLICT / ACCOUNT_CLOSED."),
      "413": err("413 DOCUMENT_TOO_LARGE — over 10MB."),
      "415": err("415 DOCUMENT_TYPE_NOT_ALLOWED — only JPEG/PNG/WebP/PDF."),
      "429": err("429 RATE_LIMITED — submissions per hour."),
      "503": err("503 AUDIT_UNAVAILABLE / ACCOUNT_CHECK_NOT_CONFIGURED — audit is written before the mutation; failure creates nothing."),
    },
  },
  "GET /api/v1/identity/verifications/queue": {
    summary: "Reviewer: verification queue (own tenant; platform admin all)",
    responses: {
      "200": ok("Queue rows without any fileRef, empty queue stated honestly, KYC-blocked notice on the screen, portsBound.",
        obj(["queue", "screen", "portsBound"], {
          queue: { type: "object", additionalProperties: true },
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 FORBIDDEN — reviewer only (platform_admin or tenant owner/admin; identity_reviewer is not self-granted)."),
    },
  },
  "GET /api/v1/identity/verifications/:id": {
    summary: "Applicant/reviewer: one verification case",
    responses: {
      "200": ok("Case view; applicant sees bn+en rejection reason without reviewer id, document refs never appear.",
        obj(["case", "screen", "portsBound"], {
          case: { type: "object", additionalProperties: true },
          screen: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "404": err("404 CASE_NOT_FOUND — unknown, another tenant's, or another applicant's case (existence not leaked)."),
    },
  },
  "POST /api/v1/identity/verifications/:id/claim": {
    summary: "Reviewer: claim a case for review",
    requestBody: jsonBody({ type: "object", properties: {
      expectedVersion: int({ minimum: 1 }) } },
      "Optimistic concurrency: a stale version conflicts."),
    responses: {
      "200": ok("Case under_review with screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — reviewer only."),
      "404": err("404 CASE_NOT_FOUND."),
      "409": err("409 VERSION_CONFLICT / CASE_ALREADY_DECIDED / SELF_REVIEW_FORBIDDEN / CASE_EXPIRED."),
    },
  },
  "POST /api/v1/identity/verifications/:id/decisions": {
    summary: "Reviewer: approve or reject with a recorded reason",
    requestBody: jsonBody({ type: "object",
      required: ["decision", "expectedVersion"],
      properties: {
        decision: enumOf(["approve", "reject"]),
        reasonCode: nullableStr({ description: "Required on reject: document_unclear|document_mismatch|document_expired|wrong_document|suspected_forgery|other (other needs reasonDetail)." }),
        reasonDetail: nullableStr(),
        expectedVersion: int({ minimum: 1 }),
      } }, "Decisions are append-only; a provider signal alone never approves."),
    responses: {
      "200": ok("Decided case with screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "400": err("400 REASON_REQUIRED / VALIDATION_FAILED."),
      "403": err("403 FORBIDDEN — reviewer only; own case is SELF_REVIEW_FORBIDDEN."),
      "404": err("404 CASE_NOT_FOUND."),
      "409": err("409 CASE_ALREADY_DECIDED / VERSION_CONFLICT / CASE_EXPIRED / ACCOUNT_CLOSED (case withdrawn, never approved)."),
      "429": err("429 RATE_LIMITED — decisions per hour."),
    },
  },
  "POST /api/v1/identity/verifications/:id/resubmit": {
    summary: "Applicant: resubmit corrected documents after rejection",
    requestBody: jsonBody({ type: "object",
      required: ["documents"],
      properties: {
        documents: arr({ type: "object", additionalProperties: true }),
        expectedVersion: int({ minimum: 1 }),
      } }, "Old decision and superseded documents are preserved."),
    responses: {
      "200": ok("Case back to submitted, submissionCount incremented, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "400": err("400 DOCUMENTS_INCOMPLETE / VALIDATION_FAILED."),
      "404": err("404 CASE_NOT_FOUND."),
      "409": err("409 CASE_NOT_RESUBMITTABLE / CASE_LOCKED / VERSION_CONFLICT."),
    },
  },
  "POST /api/v1/identity/verifications/:id/provider-check": {
    summary: "Reviewer: ask the KYC provider (none wired: honest 503)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Provider signal recorded for the reviewer; status unchanged (never auto-approve).",
        { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — reviewer only."),
      "404": err("404 CASE_NOT_FOUND."),
      "503": err("503 KYC_PROVIDER_NOT_CONFIGURED (default: no provider contract) / KYC_PROVIDER_UNAVAILABLE; case unchanged."),
    },
  },
  "POST /api/v1/identity/verifications/:id/documents/:docId/access": {
    summary: "Reviewer: one-time 5-minute document access grant",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; no direct document link exists."),
    responses: {
      "201": ok("Actor-bound single-use grant (token shown once, stored hashed) and portsBound. Redeeming bytes needs a bound filePort.",
        obj(["grant", "portsBound"], {
          grant: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 FORBIDDEN — reviewer only."),
      "404": err("404 CASE_NOT_FOUND / DOCUMENT_NOT_FOUND."),
      "503": err("503 FILE_ACCESS_NOT_CONFIGURED (default: no filePort bound, no grant issued) / AUDIT_UNAVAILABLE — grant is audited before issue."),
    },
  },

});
