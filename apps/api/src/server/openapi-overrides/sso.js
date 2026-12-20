/**
 * sso core-route OpenAPI schema overrides (18 operations, Wave 28).
 * Read from server/growth-wiring.js (route picks, permission model,
 * error translation: module status wins, details.oauthError) and
 * modules/sso routes.js / service.js / validation.js / scopes.js /
 * errors.js / kill-switch.js. Honest limits of the wired app: JSON
 * bodies only (form-encoded OAuth posts are not accepted), OAuth
 * fields live under the server envelope's data.*, this is OAuth 2.0
 * + userinfo, NOT certified OIDC (no id_token/JWKS/discovery), and
 * authorize needs a session (anonymous is 401 before the handler,
 * so status login_required only answers prompt=login without a
 * fresh-enough session). Provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, int, jsonBody, killSwitchBody,
  killSwitchRecord, killSwitchSnapshot, noBody, nullableStr, obj, ok,
  queryParam, str,
} from "./helpers.js";

const SSO_FLAGS = ["module", "clientRegistration", "authorization", "tokenIssuance"];
const SCOPE_NAMES = ["openid", "profile", "email", "offline_access"];

const scopeList = {
  description:
    "Space-delimited string or array of scope names, de-duplicated; " +
    "unknown scope is 400 INVALID_SCOPE (oauthError invalid_scope). " +
    `Catalog: ${SCOPE_NAMES.join(", ")} — no scope exposes a ` +
    "password, payment instrument or private content.",
  oneOf: [
    { type: "string" },
    { type: "array", items: enumOf(SCOPE_NAMES) },
  ],
};
const redirectUriField = str({
  minLength: 1, maxLength: 2048, format: "uri",
  description:
    "Absolute https URI (http only for loopback), no fragment, no " +
    "embedded credentials, no wildcards; stored verbatim and matched " +
    "by exact string equality at authorize/exchange time.",
});
const publicUrlField = {
  type: ["string", "null"], maxLength: 2048, format: "uri",
  description:
    "Optional public https URL (no credentials/fragment) shown on " +
    "the consent screen; absent/null/empty stores null.",
};
const clientView = obj(
  ["clientId", "ownerId", "name", "clientType", "redirectUris",
    "allowedScopes", "homepageUrl", "logoUrl", "status",
    "createdAt", "updatedAt"],
  {
    clientId: str(),
    ownerId: str({ description: "The owning session account." }),
    name: str({ minLength: 2, maxLength: 80 }),
    clientType: enumOf(["confidential", "public"]),
    redirectUris: arr(redirectUriField, { minItems: 1, maxItems: 10 }),
    allowedScopes: arr(enumOf(SCOPE_NAMES), { minItems: 1 }),
    homepageUrl: publicUrlField,
    logoUrl: publicUrlField,
    status: enumOf(["active", "disabled"]),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);
const consentClient = obj(
  ["clientId", "name", "homepageUrl", "logoUrl"],
  {
    clientId: str(), name: str(),
    homepageUrl: publicUrlField, logoUrl: publicUrlField,
  },
);
const scopeDescriptor = obj(
  ["scope", "label", "description", "claims", "required"],
  {
    scope: enumOf(SCOPE_NAMES),
    label: str(), description: str(),
    claims: arr(str()),
    required: bool(),
  },
);
const authorizeResult = {
  description:
    "One of four shapes by status: login_required (prompt=login " +
    "without a fresh session), consent_required (show the consent " +
    "descriptor), approved (code minted under prior consent), or " +
    "error (prompt=none without covering consent).",
  oneOf: [
    obj(["status", "client"], {
      status: { type: "string", enum: ["login_required"] },
      prompt: { type: "string", enum: ["login"] },
      client: consentClient,
    }),
    obj(["status", "consent"], {
      status: { type: "string", enum: ["consent_required"] },
      consent: obj(
        ["client", "scopes", "redirectUri", "state", "stateMissing"],
        {
          client: consentClient,
          scopes: arr(scopeDescriptor),
          redirectUri: str(),
          state: str(),
          stateMissing: {
            type: "boolean", enum: [false],
            description: "Always false: state is mandatory.",
          },
        },
      ),
    }),
    obj(["status", "code", "state", "scope", "expiresIn", "redirectTo"], {
      status: { type: "string", enum: ["approved"] },
      code: str({ description: "Single-use authorization code; only its hash is stored." }),
      state: str(),
      scope: str({ description: "Granted scopes, space-delimited." }),
      expiresIn: int({ minimum: 1, description: "Code lifetime in seconds (default 300)." }),
      redirectTo: str({ format: "uri", description: "Registered redirect URI with code+state query params." }),
    }),
    obj(["status", "error", "redirectTo"], {
      status: { type: "string", enum: ["error"] },
      error: { type: "string", enum: ["consent_required"] },
      redirectTo: str({ format: "uri" }),
    }),
  ],
};
// Authorize parameters, shared by GET query and approve/deny bodies.
// Both snake_case OAuth names and camelCase aliases are read.
const authorizeFields = {
  client_id: str({ description: "Client id (alias: clientId). Unknown is 400 UNKNOWN_CLIENT." }),
  clientId: str({ description: "Alias of client_id." }),
  redirect_uri: str({
    description:
      "Must exactly match a registered redirect URI (alias: " +
      "redirectUri); mismatch is 400 REDIRECT_URI_MISMATCH and is " +
      "thrown, never redirected to the unvalidated target.",
  }),
  redirectUri: str({ description: "Alias of redirect_uri." }),
  response_type: str({
    description:
      "Only \"code\" (the default when absent); anything else is 400 " +
      "UNSUPPORTED_RESPONSE_TYPE (no implicit/hybrid). Alias: responseType.",
  }),
  responseType: str({ description: "Alias of response_type." }),
  scope: {
    ...scopeList,
    description:
      "Requested scopes; absent/null/empty defaults to openid only. " +
      "Every scope must be inside the client's allowance (400 INVALID_SCOPE).",
  },
  state: str({
    minLength: 1, maxLength: 512,
    description:
      "Mandatory unguessable CSRF value, echoed back; missing/blank " +
      "is 400 STATE_REQUIRED, over 512 chars 400 INVALID_REQUEST.",
  }),
  nonce: {
    type: ["string", "null"], maxLength: 512,
    description: "Optional, stored on the code/token; no id_token is issued to carry it.",
  },
  code_challenge: str({
    pattern: "^[A-Za-z0-9_-]{43}$",
    description:
      "Mandatory PKCE S256 challenge (43-char base64url digest) for " +
      "every client; alias: codeChallenge. Missing/malformed is 400 INVALID_PKCE.",
  }),
  codeChallenge: str({ description: "Alias of code_challenge." }),
  code_challenge_method: str({
    description: "Only \"S256\" when present (plain refused, 400 INVALID_PKCE); alias: codeChallengeMethod.",
  }),
  codeChallengeMethod: str({ description: "Alias of code_challenge_method." }),
  prompt: str({
    description:
      "Space-delimited subset of none|consent|login; unknown value " +
      "or none combined with others is 400 INVALID_REQUEST. " +
      "prompt=login needs a session younger than the reauth window " +
      "(default 5 min) — a host-derived fact, never a client flag.",
  }),
};
const clientAuthFields = {
  client_id: str({
    description:
      "Client authentication: HTTP Basic (client_id:client_secret) " +
      "or these body fields (alias: clientId). Unknown client or " +
      "wrong secret is 401 INVALID_CLIENT (oauthError invalid_client, " +
      "with a www-authenticate header); a disabled client is 403 " +
      "UNAUTHORIZED_CLIENT.",
  }),
  clientId: str({ description: "Alias of client_id." }),
  client_secret: str({
    description:
      "Confidential clients must present it (alias: clientSecret); " +
      "public clients have none and rely on PKCE/token possession.",
  }),
  clientSecret: str({ description: "Alias of client_secret." }),
};
const tokenResult = obj(
  ["access_token", "token_type", "expires_in", "scope"],
  {
    access_token: str({ description: "Opaque token; only its hash is stored." }),
    token_type: { type: "string", enum: ["Bearer"] },
    expires_in: int({ minimum: 1, description: "Access-token lifetime in seconds (default 3600)." }),
    scope: str({ description: "Granted scopes, space-delimited." }),
    refresh_token: str({
      description:
        "Present only when offline_access was granted; rotates on " +
        "every refresh, and reuse of a rotated token revokes the family.",
    }),
  },
);
const ssoErr = (status, codes) => err(
  `${status} ${codes} — module code in error.code, OAuth wire ` +
  "error in error.details.oauthError.");

export const SSO_OVERRIDES = Object.freeze({
  "POST /api/v1/sso/clients": {
    summary: "Register an SSO client (secret shown once)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "redirectUris", "allowedScopes"],
      properties: {
        name: str({ minLength: 2, maxLength: 80, description: "Trimmed; 2-80 chars (400 INVALID_CLIENT_NAME)." }),
        clientType: enumOf(["confidential", "public"], {
          description: "Default confidential; other values 400 INVALID_CLIENT_TYPE. Public clients get no secret.",
        }),
        redirectUris: arr(redirectUriField, {
          minItems: 1, maxItems: 10,
          description: "1-10 unique redirect URIs (400 INVALID_REDIRECT_URI).",
        }),
        allowedScopes: { ...scopeList, description: `${scopeList.description} Must include openid.` },
        homepageUrl: publicUrlField,
        logoUrl: publicUrlField,
      },
    }, "Owner is the session account; body ownerId is never read."),
    responses: {
      "201": ok("Registered client; clientSecret is returned exactly once (null for public clients).",
        obj(["client", "clientSecret", "secretShownOnce"], {
          client: clientView,
          clientSecret: nullableStr(),
          secretShownOnce: bool(),
        })),
      "400": ssoErr(400, "INVALID_CLIENT_TYPE / INVALID_CLIENT_NAME / INVALID_REDIRECT_URI / INVALID_URL / INVALID_SCOPE"),
      "503": ssoErr(503, "MODULE_DISABLED — clientRegistration (or module) kill-switch off"),
    },
  },
  "GET /api/v1/sso/clients": {
    summary: "List own SSO clients",
    responses: {
      "200": ok("The session account's clients (secret hashes never leave the server).",
        obj(["clients"], { clients: arr(clientView) })),
    },
  },
  "GET /api/v1/sso/clients/:id": {
    summary: "Get one own SSO client",
    responses: {
      "200": ok("The client.", obj(["client"], { client: clientView })),
      "404": err("404 CLIENT_NOT_FOUND — missing or another owner's client (indistinguishable)."),
    },
  },
  "PATCH /api/v1/sso/clients/:id": {
    summary: "Update an SSO client (narrowing revokes excess tokens/codes)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({ minLength: 2, maxLength: 80 }),
        redirectUris: arr(redirectUriField, {
          minItems: 1, maxItems: 10,
          description: "Replaces the list; unused codes bound to a removed URI are revoked.",
        }),
        allowedScopes: {
          ...scopeList,
          description: "Must include openid; narrowing revokes live tokens and unused codes exceeding it.",
        },
        homepageUrl: publicUrlField,
        logoUrl: publicUrlField,
      },
    }, "Only fields present are changed; clientType is not patchable."),
    responses: {
      "200": ok("The updated client.", obj(["client"], { client: clientView })),
      "400": ssoErr(400, "INVALID_CLIENT_NAME / INVALID_REDIRECT_URI / INVALID_URL / INVALID_SCOPE"),
      "404": err("404 CLIENT_NOT_FOUND — missing or another owner's client."),
    },
  },
  "POST /api/v1/sso/clients/:id/rotate-secret": {
    summary: "Rotate a confidential client's secret (old one dies at once)",
    requestBody: noBody(),
    responses: {
      "200": ok("New secret, shown once.",
        obj(["clientId", "clientSecret", "secretShownOnce"], {
          clientId: str(), clientSecret: str(),
          secretShownOnce: { type: "boolean", enum: [true] },
        })),
      "400": ssoErr(400, "PUBLIC_CLIENT — public clients have no secret to rotate"),
      "404": err("404 CLIENT_NOT_FOUND — missing or another owner's client."),
    },
  },
  "POST /api/v1/sso/clients/:id/disable": {
    summary: "Disable an SSO client (revokes all its tokens and unused codes)",
    requestBody: noBody(),
    responses: {
      "200": ok("Disabled client with revocation counts.",
        obj(["client", "tokensRevoked", "codesRevoked"], {
          client: clientView,
          tokensRevoked: int({ minimum: 0 }),
          codesRevoked: int({ minimum: 0 }),
        })),
      "404": err("404 CLIENT_NOT_FOUND — missing or another owner's client."),
    },
  },
  "POST /api/v1/sso/clients/:id/enable": {
    summary: "Re-enable an SSO client (revoked tokens/codes stay dead)",
    requestBody: noBody(),
    responses: {
      "200": ok("The re-enabled client.", obj(["client"], { client: clientView })),
      "404": err("404 CLIENT_NOT_FOUND — missing or another owner's client."),
    },
  },
  "GET /api/v1/sso/authorize": {
    summary: "Validate an authorization request (consent descriptor or code)",
    parameters: Object.entries(authorizeFields).map(([name, schema]) =>
      queryParam(name, schema, schema.description ?? "")),
    responses: {
      "200": ok("Authorize outcome by status (see schema).", authorizeResult),
      "400": ssoErr(400, "UNKNOWN_CLIENT / REDIRECT_URI_MISMATCH / UNSUPPORTED_RESPONSE_TYPE / INVALID_SCOPE / STATE_REQUIRED / INVALID_PKCE / INVALID_REQUEST"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — client is disabled"),
      "503": ssoErr(503, "MODULE_DISABLED — authorization kill-switch off"),
    },
  },
  "POST /api/v1/sso/authorize/approve": {
    summary: "Approve consent and mint an authorization code",
    requestBody: jsonBody({
      type: "object",
      properties: {
        ...authorizeFields,
        granted_scopes: {
          ...scopeList,
          description:
            "Scopes the user actually grants (alias: grantedScopes); " +
            "absent grants everything requested. Must be a subset of " +
            "the request and keep openid (400 INVALID_SCOPE).",
        },
        grantedScopes: { description: "Alias of granted_scopes." },
      },
    }, "Every authorize parameter is re-validated from scratch; the consent descriptor is never trusted."),
    responses: {
      "200": ok("Approved (code + redirectTo), or login_required when prompt=login lacks a fresh session.",
        authorizeResult),
      "400": ssoErr(400, "UNKNOWN_CLIENT / REDIRECT_URI_MISMATCH / UNSUPPORTED_RESPONSE_TYPE / INVALID_SCOPE / STATE_REQUIRED / INVALID_PKCE / INVALID_REQUEST"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — client is disabled"),
      "503": ssoErr(503, "MODULE_DISABLED — authorization kill-switch off"),
    },
  },
  "POST /api/v1/sso/authorize/deny": {
    summary: "Deny consent (access_denied redirect descriptor)",
    requestBody: jsonBody({ type: "object", properties: { ...authorizeFields } }),
    responses: {
      "200": ok("Denial descriptor; no code is minted and no consent recorded.",
        obj(["status", "error", "redirectTo"], {
          status: { type: "string", enum: ["denied"] },
          error: { type: "string", enum: ["access_denied"] },
          redirectTo: str({ format: "uri" }),
        })),
      "400": ssoErr(400, "UNKNOWN_CLIENT / REDIRECT_URI_MISMATCH / UNSUPPORTED_RESPONSE_TYPE / INVALID_SCOPE / STATE_REQUIRED / INVALID_PKCE / INVALID_REQUEST"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — client is disabled"),
      "503": ssoErr(503, "MODULE_DISABLED — authorization kill-switch off"),
    },
  },
  "POST /api/v1/sso/token": {
    summary: "Exchange a code or refresh token (PKCE mandatory, rotation on refresh)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        grant_type: enumOf(["authorization_code", "refresh_token"], {
          description:
            "Only these two grants exist (alias: grantType); password/" +
            "client_credentials/implicit are 400 UNSUPPORTED_GRANT_TYPE.",
        }),
        grantType: str({ description: "Alias of grant_type." }),
        code: str({ description: "Authorization code (authorization_code grant); burned on first presentation by its own client." }),
        redirect_uri: str({ description: "Must exactly match the authorize-time URI (alias: redirectUri)." }),
        redirectUri: str({ description: "Alias of redirect_uri." }),
        code_verifier: str({
          pattern: "^[A-Za-z0-9\\-._~]{43,128}$",
          description: "PKCE verifier (alias: codeVerifier); malformed 400 INVALID_PKCE, mismatch 400 PKCE_VERIFICATION_FAILED.",
        }),
        codeVerifier: str({ description: "Alias of code_verifier." }),
        refresh_token: str({ description: "Refresh token (refresh_token grant; alias: refreshToken)." }),
        refreshToken: str({ description: "Alias of refresh_token." }),
        scope: {
          ...scopeList,
          description: "Refresh only: narrow the token's scopes (offline_access is always kept).",
        },
        ...clientAuthFields,
      },
    }, "JSON body only; form-encoded OAuth posts are not accepted."),
    responses: {
      "200": ok("Minted tokens (refresh_token only with offline_access).", tokenResult),
      "400": ssoErr(400, "UNSUPPORTED_GRANT_TYPE / INVALID_CODE / CODE_CLIENT_MISMATCH / CODE_REPLAYED / CODE_REVOKED / CODE_EXPIRED / REDIRECT_URI_MISMATCH / INVALID_PKCE / PKCE_VERIFICATION_FAILED / SCOPE_NO_LONGER_ALLOWED / CONSENT_REVOKED / INVALID_REFRESH_TOKEN / REFRESH_REUSE_DETECTED / REFRESH_REVOKED / REFRESH_EXPIRED / INVALID_SCOPE"),
      "401": ssoErr(401, "INVALID_CLIENT — unknown client or wrong secret"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — client is disabled"),
      "503": ssoErr(503, "MODULE_DISABLED — tokenIssuance kill-switch off"),
    },
  },
  "POST /api/v1/sso/revoke": {
    summary: "Revoke a token (RFC 7009; always 200 for authenticated clients)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        token: str({
          description:
            "Access or refresh token; revoking a refresh token kills " +
            "its whole family. Unknown/other-client tokens answer the " +
            "same empty 200 — nothing is revealed.",
        }),
        ...clientAuthFields,
      },
    }, "Never gated by the kill-switch: turning the module off must not trap live tokens."),
    responses: {
      "200": ok("Empty data object, whether or not the token existed.",
        { type: "object", properties: {}, additionalProperties: false }),
      "401": ssoErr(401, "INVALID_CLIENT — unknown client or wrong secret"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — client is disabled"),
    },
  },
  "POST /api/v1/sso/introspect": {
    summary: "Introspect a token (RFC 7662, confidential clients only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        token: str({ description: "Token to check; unknown/expired/revoked/other-client all answer active:false." }),
        ...clientAuthFields,
      },
    }),
    responses: {
      "200": ok("Active token facts, or { active: false } with no oracle detail.",
        {
          oneOf: [
            obj(["active"], { active: { type: "boolean", enum: [false] } }),
            obj(["active", "client_id", "sub", "scope", "token_type",
              "token_kind", "iat", "exp"], {
              active: { type: "boolean", enum: [true] },
              client_id: str(),
              sub: str({ description: "The user the token was issued for." }),
              scope: str(),
              token_type: { type: "string", enum: ["Bearer"] },
              token_kind: enumOf(["access", "refresh"]),
              iat: int({ description: "Issued-at, epoch seconds." }),
              exp: int({ description: "Expiry, epoch seconds." }),
            }),
          ],
        }),
      "401": ssoErr(401, "INVALID_CLIENT — unknown client or wrong secret"),
      "403": ssoErr(403, "UNAUTHORIZED_CLIENT — disabled client, or public client (introspection needs a confidential client)"),
    },
  },
  "GET /api/v1/sso/userinfo": {
    summary: "Consented identity claims for a Bearer access token",
    parameters: [{
      name: "Authorization", in: "header", required: true,
      description: "Bearer <access_token>. The session cookie plays no part here.",
      schema: { type: "string", pattern: "^[Bb]earer .+" },
    }],
    responses: {
      "200": ok("Claims filtered by the token's consented scopes (allowlist only).",
        obj(["sub"], {
          sub: str({ description: "Stable user id; always present." }),
          name: { type: ["string", "null"], description: "profile scope." },
          picture: { type: ["string", "null"], description: "profile scope; avatar URL or null." },
          locale: { type: ["string", "null"], description: "profile scope." },
          email: { type: ["string", "null"], description: "email scope." },
          email_verified: { type: ["boolean", "null"], description: "email scope." },
        })),
      "401": ssoErr(401, "INVALID_TOKEN — missing, invalid, expired or revoked access token (oauthError invalid_token)"),
      "503": ssoErr(503, "MODULE_DISABLED — module kill-switch off; existing tokens stop being honoured"),
    },
  },
  "GET /api/v1/sso/consents": {
    summary: "List apps the user has authorized (live consent only)",
    responses: {
      "200": ok("Live consents with scope descriptors.",
        obj(["consents"], {
          consents: arr(obj(
            ["clientId", "clientName", "homepageUrl", "scopes",
              "grantedAt", "updatedAt", "expiresAt"],
            {
              clientId: str(),
              clientName: nullableStr({ description: "Null if the client record is gone." }),
              homepageUrl: publicUrlField,
              scopes: arr(scopeDescriptor, { description: "Only scopes whose consent is still live." }),
              grantedAt: dateTime(),
              updatedAt: dateTime(),
              expiresAt: { type: ["string", "null"], format: "date-time" },
            },
          )),
        })),
    },
  },
  "DELETE /api/v1/sso/consents/:clientId": {
    summary: "Withdraw consent (kills the pair's tokens and unused codes)",
    responses: {
      "200": ok("Withdrawal outcome; consentExisted false when there was nothing to withdraw.",
        obj(["consentExisted", "tokensRevoked", "codesRevoked"], {
          consentExisted: bool(),
          tokensRevoked: int({ minimum: 0 }),
          codesRevoked: int({ minimum: 0 }),
        })),
    },
  },
  "GET /api/v1/sso/kill-switch": {
    summary: "SSO kill-switch flags and history (audit read)",
    responses: {
      "200": ok("Flag snapshot.", killSwitchSnapshot(SSO_FLAGS)),
    },
  },
  "POST /api/v1/sso/kill-switch": {
    summary: "Toggle an SSO kill-switch flag (reason required to disable)",
    requestBody: killSwitchBody(SSO_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(SSO_FLAGS)),
      "400": err("400 INVALID_FIELD (enabled not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
