/**
 * tenant core-route OpenAPI schema overrides (4 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  arr,
  dateTime,
  enumOf,
  err,
  jsonBody,
  obj,
  ok,
  str,
} from "./helpers.js";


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

// ---- tenant invites / terms versions views (Wave 26 routes) ----------------

const tenantRoles = ["owner", "admin", "manager", "member", "viewer"];
const myInviteView = obj(
  ["id", "tenantId", "tenantSlug", "tenantName", "tenantStatus",
   "role", "status", "expiresAt", "createdAt"],
  {
    id: str(), tenantId: str(), tenantSlug: str(), tenantName: str(),
    tenantStatus: enumOf(
      ["draft", "pending_review", "active", "suspended"],
      {
        description:
          "Closed tenants' invites are excluded entirely; a " +
          "suspended tenant stays listed so the client can " +
          "explain why accepting waits.",
      }),
    role: enumOf(tenantRoles),
    status: { const: "pending" },
    expiresAt: dateTime(), createdAt: dateTime(),
  },
);

export const TENANT_OVERRIDES = Object.freeze({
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

  // ---- Wave 26 tenant invites + terms versions (Wave 27) ----
  "GET /api/v1/tenants/my-invites": {
    summary: "List pending tenant invites addressed to the caller",
    responses: {
      "200": ok("Pending, unexpired invites across all tenants, " +
        "soonest expiry first, at most 100. Bound to the " +
        "session account only — no parameter can name someone " +
        "else.",
        obj(["invites"], { invites: arr(myInviteView) })),
    },
  },

  "POST /api/v1/tenants/:id/members/invite": {
    summary: "Invite by exact email or handle (uniform 202)",
    requestBody: jsonBody({
      type: "object",
      required: ["identifier", "role"],
      properties: {
        identifier: str({
          description:
            "Exact email or handle (trimmed length 1-254). " +
            "Trimmed and lowercased " +
            "server-side; one leading \"@\" is stripped for " +
            "handles; whitespace/control characters are 400 " +
            "VALIDATION_ERROR. Containing \"@\" means email, " +
            "otherwise handle.",
        }),
        role: enumOf(tenantRoles, {
          description:
            "Must not outrank the caller's own tenant role " +
            "(403 ESCALATION_BLOCKED).",
        }),
      },
    }, "The lookup is the invite and the answer is uniform: " +
       "existing account, already-member, nonexistent target " +
       "and at-cap tenant all answer the same 202 with no " +
       "account or invite id, so this is not an existence " +
       "oracle. Only actor-side failures surface. No membership " +
       "exists until the invited account accepts."),
    responses: {
      "202": ok("Always this shape for an actor-valid request.",
        obj(["inviteSent"], { inviteSent: { const: true } })),
      "400": err("400 VALIDATION_ERROR — identifier shape or unknown role."),
      "403": err("403 PERMISSION_DENIED (no members:manage), ESCALATION_BLOCKED (role above caller's) or TENANT_SUSPENDED."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant, or caller is not a member (identical)."),
      "503": err("503 MODULE_DISABLED — membership kill switch off, or no invite resolver wired."),
    },
  },

});
