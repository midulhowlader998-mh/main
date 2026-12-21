/**
 * tenant OpenAPI schema overrides (25 operations — every tenant route;
 * Wave 30 completed 23, steps 36-40 replaced the create handler with
 * the atomic creation layer and added creation-status + slug-check).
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
  noBody,
  nullableStr,
  obj,
  queryParam,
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


// ---- Wave 30: remaining tenant routes -----------------------------------
// Read from modules/tenant routes.ts + service.ts + kill-switch.ts +
// errors.ts and wiring.js TENANT_ROUTE_PERMISSIONS / invite probe /
// RBAC mirror. Kill-switch body is { flag, enabled, reason } (not
// `value`); a non-string reason is coerced to null by the route, and
// disabling without a string reason is 400 VALIDATION_ERROR (this
// module has no REASON_REQUIRED / UNKNOWN_FLAG codes).

const tenantKillFlags = ["module", "creation", "membership"];
const tenantKillRecord = obj(["flag", "value", "by", "reason", "at"], {
  flag: enumOf(tenantKillFlags),
  value: bool(),
  by: str({ description: "Session account that made the change." }),
  reason: nullableStr({ description: "String reason as sent; null when absent/non-string." }),
  at: dateTime(),
});
const tenantWithRole = obj([...tenantView.required, "role"], {
  ...tenantView.properties,
  role: enumOf(tenantRoles),
});
const memberView = obj(["accountId", "role", "joinedAt"], {
  accountId: str(), role: enumOf(tenantRoles), joinedAt: dateTime(),
});
const inviteListView = obj(
  ["id", "tenantId", "source", "role", "status", "expiresAt", "createdAt"],
  {
    id: str(), tenantId: str(),
    source: enumOf(["account", "identifier"], {
      description:
        "account: inviter named the account id, so accountId is shown " +
        "and identifier absent. identifier: only the identifier the " +
        "inviter typed is shown (null on a pre-SEC-37 row), never an " +
        "accountId — the row looks identical whether or not anyone matched.",
    }),
    accountId: str({ description: "Only on source=account rows." }),
    identifier: { type: ["string", "null"], description: "Only on source=identifier rows." },
    role: enumOf(tenantRoles),
    status: { const: "pending", description: "The list holds pending, unexpired invites only." },
    expiresAt: dateTime(), createdAt: dateTime(),
  },
);

const creationSeed = obj(
  ["seedVersion", "settings", "ownerRole", "roles"],
  {
    seedVersion: int({ minimum: 1 }),
    settings: tenantView.properties.settings,
    ownerRole: { const: "owner" },
    roles: arr(obj(["role", "permissions"], {
      role: enumOf(tenantRoles),
      permissions: arr(str({
        description: "Tenant permission codes (tenant:read, tenant:settings, ...).",
      })),
    })),
  });
const creationFields = {
  tenantId: str(),
  ownerRole: { const: "owner" },
  seed: creationSeed,
  replayed: bool({
    description: "True when an idempotent replay returned the original creation result (settings are the creation-time snapshot, not live settings).",
  }),
  auditHookDelivered: {
    type: ["boolean", "null"],
    description: "Live audit-hook delivery for this call; null on replay (no hook runs). The audit record is in the outbox either way.",
  },
};
const tenantCreatedView = obj(
  [...tenantView.required, "tenantId", "ownerRole", "seed",
   "replayed", "auditHookDelivered"],
  { ...tenantView.properties, ...creationFields });
const tenantReplayView = obj(
  ["id", "slug", "kind", "status", "settings", "createdAt",
   "tenantId", "ownerRole", "seed", "replayed", "auditHookDelivered"],
  {
    ...tenantView.properties, ...creationFields,
    memberCount: {
      type: "integer", minimum: 0,
      description: "Present while the caller is still a member; a former owner replaying gets the creation snapshot without live counts.",
    },
    maxMembers: {
      type: "integer", minimum: 1,
      description: "Present while the caller is still a member, as memberCount.",
    },
  });

export const TENANT_OVERRIDES = Object.freeze({
  "POST /api/v1/tenants": {
    summary: "Create a tenant atomically (steps 36-40; draft, creator is owner, session binds)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Idempotency key, 16-128 chars [A-Za-z0-9_-]. Wins over the " +
        "body's idempotencyKey; one of the two is REQUIRED — a " +
        "missing key is 400 VALIDATION_ERROR, never a silent mint. " +
        "Same key + same data replays the original result (200); " +
        "same key + different data is 409 IDEMPOTENCY_CONFLICT.",
      schema: { type: "string", pattern: "^[A-Za-z0-9_-]{16,128}$" },
    }],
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
            "refused (422 NAME_RESERVED), a taken slug is 409 SUBDOMAIN_TAKEN.",
        }),
        kind: tenantView.properties.kind,
        displayName: str({
          minLength: 1, maxLength: 120,
          description: "Trimmed; 1-120 chars with a letter/number; control/BiDi-spoofing characters are 400 VALIDATION_ERROR.",
        }),
        locale: enumOf(["bn", "en"], {
          description: "Optional, default \"bn\". Any other value is 400 VALIDATION_ERROR — never silently coerced.",
        }),
        timezone: str({
          description:
            "Optional IANA timezone, default \"Asia/Dhaka\"; an " +
            "unknown name is 422 SETTINGS_INVALID.",
        }),
        brandColor: str({
          pattern: "^#[0-9a-fA-F]{6}$",
          description: "Optional #rrggbb, default \"#14532d\"; stored lowercase. Anything else is 422 SETTINGS_INVALID.",
        }),
        idempotencyKey: str({
          pattern: "^[A-Za-z0-9_-]{16,128}$",
          description: "Alternative to the Idempotency-Key header (header wins). One of the two is required.",
        }),
      },
    }, "Strict allowlist: any other field (ownerAccountId, role, status, id, maxMembers, ...) is 400 VALIDATION_ERROR — the actor is the session account and the member cap is a plan property. Attempts are budgeted per account (default 10/hour, failures included, replays excluded)."),
    responses: {
      "201": ok("Draft tenant created in one atomic commit (tenant + owner membership + settings/role seed + creation record + audit outbox); public site stays draft until review. Session binds to the new tenant.",
        tenantCreatedView),
      "200": ok("Idempotent replay of the original creation (replayed: true). Grants nothing new: no RBAC re-mirror, and the session binds only if the caller is still a member.",
        tenantReplayView),
      "400": err("400 VALIDATION_ERROR — missing/malformed idempotency key, unknown/mass-assignment field, bad kind/locale/displayName."),
      "403": err("403 ACCOUNT_NOT_ELIGIBLE — this account cannot create a tenant (reason never disclosed)."),
      "409": err("409 SUBDOMAIN_TAKEN (slug claimed, including losing a concurrent race) or IDEMPOTENCY_CONFLICT (key reused with different data)."),
      "422": err("422 NAME_RESERVED, SETTINGS_INVALID (timezone/brandColor), or QUOTA_EXCEEDED (open-owned or lifetime creation cap)."),
      "429": err("429 CREATION_RATE_LIMITED — per-account creation-attempt budget spent."),
      "500": err("500 CREATION_FAILED — creation failed and was rolled back or recorded honestly; never a fake success."),
      "503": err("503 MODULE_DISABLED — tenant creation kill switch off (a replay of an earlier creation still answers)."),
    },
  },

  "GET /api/v1/tenants/creation/:key": {
    summary: "Own tenant-creation record by idempotency key (steps 36-40)",
    responses: {
      "200": ok("The caller's own creation record for this key. Another account's key and an unknown key answer the identical 404.",
        obj(["status", "slug", "createdAt"], {
          status: enumOf(["completed", "failed", "orphaned"]),
          tenantId: str({ description: "Present on completed records." }),
          slug: str(),
          failure: str({ description: "Honest failure note; failed/orphaned records only." }),
          createdAt: dateTime(),
        })),
      "400": err("400 VALIDATION_ERROR — malformed key."),
      "404": err("404 CREATION_NOT_FOUND — no creation record for this key under this account."),
    },
  },

  "GET /api/v1/tenants/slug-check/:slug": {
    summary: "Slug availability check (steps 36-40, enumeration-braked)",
    responses: {
      "200": ok("Availability of the normalised slug. Budgeted per account (default 60/hour) and by the strict slug IP bucket; eligibility is required, so this is not an anonymous oracle.",
        obj(["slug", "available"], {
          slug: str({ description: "Normalised slug as checked." }),
          available: bool(),
        })),
      "400": err("400 VALIDATION_ERROR — malformed slug."),
      "403": err("403 ACCOUNT_NOT_ELIGIBLE — this account cannot create a tenant."),
      "422": err("422 NAME_RESERVED — reserved/look-alike slug."),
      "429": err("429 CREATION_RATE_LIMITED (per-account slug-check budget) or RATE_LIMITED (strict slug IP bucket)."),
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

  // ---- Wave 30 tenant completion (18) ----
  "GET /api/v1/tenants/kill-switch": {
    summary: "Platform: tenant kill-switch snapshot",
    responses: {
      "200": ok("Current flags and append-only toggle history. Reads, context switching and export stay available while flags are off; mutations answer 503 MODULE_DISABLED.",
        obj(["flags", "history"], {
          flags: obj(tenantKillFlags, {
            module: bool(), creation: bool(), membership: bool(),
          }),
          history: arr(tenantKillRecord),
        })),
      "403": err("403 PERMISSION_DENIED — platform.audit.read required (re-checked in the handler)."),
    },
  },

  "POST /api/v1/tenants/kill-switch": {
    summary: "Platform: toggle a tenant kill-switch flag",
    requestBody: jsonBody({
      type: "object",
      required: ["flag", "enabled"],
      properties: {
        flag: enumOf(tenantKillFlags, {
          description: "module = all mutations, creation = new tenants, membership = invite/accept/decline/revoke/role/member removal. An unknown flag is 400 VALIDATION_ERROR.",
        }),
        enabled: bool({
          description: "Must be a JSON boolean (this route reads `enabled`, not `value`); anything else is 400 VALIDATION_ERROR.",
        }),
        reason: str({
          description: "Required (non-empty string) when disabling. A non-string reason is coerced to null by the route and then refused as 400 VALIDATION_ERROR.",
        }),
      },
    }),
    responses: {
      "200": ok("The recorded toggle. If persisting it fails the flag is rolled back and the error surfaces — never a reported toggle a restart would undo.", tenantKillRecord),
      "400": err("400 VALIDATION_ERROR — non-boolean enabled, unknown flag, or disabling without a string reason."),
      "403": err("403 PERMISSION_DENIED — platform.kill_switch.toggle required."),
    },
  },

  "GET /api/v1/tenants": {
    summary: "List tenants the caller belongs to (with their role)",
    responses: {
      "200": ok("Every non-closed tenant the caller is a member of, each with the caller's role. Unpaginated; no query parameters are read.",
        obj(["tenants"], { tenants: arr(tenantWithRole) })),
    },
  },

  "GET /api/v1/tenants/:id": {
    summary: "Get one tenant the caller belongs to",
    responses: {
      "200": ok("The tenant view (suspended tenants stay readable by members).", tenantView),
      "404": err("404 TENANT_NOT_FOUND — unknown, closed, or caller is not a member (indistinguishable; existence never leaks)."),
    },
  },

  "PATCH /api/v1/tenants/:id/settings": {
    summary: "Update tenant settings (partial; unknown fields ignored)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        displayName: str({ maxLength: 120, description: "Trimmed before storing; blank after trim or over 120 chars (raw length) is 422 SETTINGS_INVALID." }),
        brandColor: str({ pattern: "^#[0-9a-fA-F]{6}$", description: "Stored lowercased." }),
        locale: enumOf(["bn", "en"], { description: "Exact values only here — unlike creation, anything else is 422 SETTINGS_INVALID, never coerced." }),
        timezone: str({ description: "IANA timezone name; unknown names are 422 SETTINGS_INVALID." }),
      },
    }, "Every field is optional; an empty object is a no-op 200. Only these four fields are read."),
    responses: {
      "200": ok("Tenant view with the updated settings.", tenantView),
      "403": err("403 PERMISSION_DENIED (owner/admin only) or TENANT_SUSPENDED."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
      "422": err("422 SETTINGS_INVALID — a supplied field failed validation."),
      "503": err("503 MODULE_DISABLED — module kill switch off."),
    },
  },

  "GET /api/v1/tenants/:id/members": {
    summary: "List tenant members",
    responses: {
      "200": ok("All members with role and join time, unpaginated.",
        obj(["members"], { members: arr(memberView) })),
      "403": err("403 PERMISSION_DENIED — owner/admin/manager only (member/viewer hold the dotted read code but not tenant:members:read; both gates must pass)."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
    },
  },

  "POST /api/v1/tenants/:id/members": {
    summary: "Invite a known account id to join (202; no membership until they accept)",
    requestBody: jsonBody({
      type: "object",
      required: ["accountId", "role"],
      properties: {
        accountId: str({
          description: "Account to invite. A missing/non-string value is treated as \"\" (an owner/admin caller then gets 404 ACCOUNT_NOT_FOUND from the wiring probe, before service validation).",
        }),
        role: enumOf(tenantRoles, {
          description: "Must not outrank the caller's own tenant role (403 ESCALATION_BLOCKED).",
        }),
      },
    }, "Invite only: nobody becomes a member by being named, and no RBAC grant is mirrored for this 202."),
    responses: {
      "202": ok("Pending invite (source=account). A fresh invite supersedes the account's previous pending invite.",
        obj(["id", "tenantId", "source", "accountId", "role", "status", "expiresAt", "createdAt"], {
          id: str(), tenantId: str(), source: { const: "account" },
          accountId: str(), role: enumOf(tenantRoles),
          status: { const: "pending" }, expiresAt: dateTime(), createdAt: dateTime(),
        })),
      "400": err("400 VALIDATION_ERROR — blank accountId or unknown role."),
      "403": err("403 PERMISSION_DENIED (owner/admin only), ESCALATION_BLOCKED, or TENANT_SUSPENDED."),
      "404": err("404 TENANT_NOT_FOUND (unknown/closed/non-member) or ACCOUNT_NOT_FOUND (no account with that id; probed only for owner/admin callers)."),
      "409": err("409 MEMBER_DUPLICATE — already a member."),
      "422": err("422 QUOTA_EXCEEDED — members plus live pending invites reached maxMembers."),
      "503": err("503 MODULE_DISABLED — membership kill switch off."),
    },
  },

  "GET /api/v1/tenants/:id/invites": {
    summary: "List pending invites (identifier rows anonymized, SEC-37)",
    responses: {
      "200": ok("Pending, unexpired invites. Identifier-addressed rows show only the identifier as typed — identical whether or not an account matched — and are revocable by id.",
        obj(["invites"], { invites: arr(inviteListView) })),
      "403": err("403 PERMISSION_DENIED — owner/admin (members:manage) only."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
    },
  },

  "POST /api/v1/tenants/invites/:inviteId/accept": {
    summary: "Accept an invite addressed to you (creates the membership)",
    requestBody: noBody(),
    responses: {
      "201": ok("Membership created and mirrored into RBAC; quota, tenant status and the inviter's current rank were re-validated at accept time.",
        obj(["accountId", "role", "tenantId"], {
          accountId: str(), role: enumOf(tenantRoles), tenantId: str(),
        })),
      "403": err("403 TENANT_SUSPENDED — accepting waits until reactivation."),
      "404": err("404 INVITE_NOT_FOUND — unknown invite, a blind identifier row, or an invite addressed to another account (indistinguishable)."),
      "409": err("409 INVITE_INVALID (not pending, expired, closed tenant, or inviter no longer holds the rank) or MEMBER_DUPLICATE."),
      "422": err("422 QUOTA_EXCEEDED — tenant is at maxMembers."),
      "503": err("503 MODULE_DISABLED — only on the not-found path: the membership kill-switch check sits inside that branch, so a valid invite still accepts while membership is off (documented as implemented)."),
    },
  },

  "POST /api/v1/tenants/invites/:inviteId/decline": {
    summary: "Decline an invite addressed to you",
    requestBody: noBody(),
    responses: {
      "200": ok("Declined. An identifier-addressed invite converts to a blind row instead of vanishing, so the owner's list cannot prove the account exists.",
        obj(["declined"], { declined: { const: true } })),
      "404": err("404 INVITE_NOT_FOUND — unknown, blind, or another account's invite."),
      "409": err("409 INVITE_INVALID — invite is no longer pending (an expired-but-pending invite can still be declined; expiry is not checked here)."),
      "503": err("503 MODULE_DISABLED — only on the not-found path (see accept)."),
    },
  },

  "DELETE /api/v1/tenants/:id/invites/:inviteId": {
    summary: "Revoke a pending invite (membership managers only)",
    requestBody: noBody(),
    responses: {
      "200": ok("Invite revoked (blind identifier rows revoke the same way, freeing the quota slot).",
        obj(["revoked"], { revoked: { const: true } })),
      "403": err("403 PERMISSION_DENIED — owner/admin only."),
      "404": err("404 TENANT_NOT_FOUND or INVITE_NOT_FOUND (unknown invite or invite of another tenant)."),
      "409": err("409 INVITE_INVALID — invite is no longer pending."),
      "503": err("503 MODULE_DISABLED — only when the invite is not found in this tenant (the check sits in that branch)."),
    },
  },

  "PATCH /api/v1/tenants/:id/members/:accountId/role": {
    summary: "Change a member's tenant role (mirrored into RBAC)",
    requestBody: jsonBody({
      type: "object",
      required: ["role"],
      properties: {
        role: enumOf(tenantRoles, {
          description: "Nobody changes their own role, grants above their own rank, or demotes a higher-ranked member (403 ESCALATION_BLOCKED).",
        }),
      },
    }),
    responses: {
      "200": ok("The member's new role.",
        obj(["accountId", "role"], { accountId: str(), role: enumOf(tenantRoles) })),
      "400": err("400 VALIDATION_ERROR — unknown role."),
      "403": err("403 PERMISSION_DENIED (owner/admin only), ESCALATION_BLOCKED, or TENANT_SUSPENDED."),
      "404": err("404 TENANT_NOT_FOUND or MEMBER_NOT_FOUND."),
      "409": err("409 LAST_OWNER — the last owner cannot be demoted."),
      "503": err("503 MODULE_DISABLED — only on the self-change path (the check sits in that branch; other role changes proceed while membership is off, as implemented)."),
    },
  },

  "DELETE /api/v1/tenants/:id/members/:accountId": {
    summary: "Remove a member, or leave the tenant yourself",
    requestBody: noBody("No body fields are read. Self-removal (leaving) needs no manage permission and works while suspended; removing someone else needs owner/admin."),
    responses: {
      "200": ok("Membership deleted, RBAC mirror revoked, and the removed member's session bindings to this tenant cleared.",
        obj(["removed"], { removed: { const: true } })),
      "403": err("403 PERMISSION_DENIED (removing another member), ESCALATION_BLOCKED (target outranks caller), or TENANT_SUSPENDED (non-self removal)."),
      "404": err("404 TENANT_NOT_FOUND or MEMBER_NOT_FOUND."),
      "409": err("409 LAST_OWNER — the last owner cannot be removed or leave."),
      "503": err("503 MODULE_DISABLED — non-self removal while the membership kill switch is off (self-leave is not gated)."),
    },
  },

  "POST /api/v1/tenants/:id/submit-review": {
    summary: "Submit a draft tenant for platform review",
    requestBody: noBody(),
    responses: {
      "200": ok("Tenant view, now pending_review (only draft can submit; the public site stays draft until platform activation).", tenantView),
      "403": err("403 PERMISSION_DENIED (owner/admin only) or TENANT_SUSPENDED."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
      "409": err("409 INVALID_TRANSITION — tenant is not in draft."),
      "503": err("503 MODULE_DISABLED — module kill switch off."),
    },
  },

  "POST /api/v1/tenants/:id/activate": {
    summary: "Platform: approve a tenant under review (activate)",
    requestBody: noBody(),
    responses: {
      "200": ok("Tenant view, now active. Reachable from pending_review, and from suspended (platform transition table allows suspended -> active).", tenantView),
      "403": err("403 PERMISSION_DENIED — platform.tenant.review required; tenant ownership confers no platform power."),
      "404": err("404 TENANT_NOT_FOUND — unknown or closed tenant."),
      "409": err("409 INVALID_TRANSITION — tenant is not pending_review/suspended."),
      "503": err("503 MODULE_DISABLED — module kill switch off."),
    },
  },

  "POST /api/v1/tenants/:id/suspension": {
    summary: "Platform: suspend a tenant, or reactivate it with suspended:false",
    requestBody: jsonBody({
      type: "object",
      properties: {
        suspended: bool({
          description: "Only literal false reactivates (restoring the pre-suspension status, or draft); absent, true, or any other value suspends. Never an error.",
        }),
      },
    }, "Suspension preserves all data and memberships; bound sessions lose the context on their next request."),
    responses: {
      "200": ok("Tenant view after suspension/reactivation.", tenantView),
      "403": err("403 PERMISSION_DENIED — platform.tenant.suspend required."),
      "404": err("404 TENANT_NOT_FOUND — unknown or closed tenant."),
      "409": err("409 INVALID_TRANSITION — e.g. suspending an already-suspended tenant, or reactivating one that is not suspended."),
      "503": err("503 MODULE_DISABLED — module kill switch off."),
    },
  },

  "POST /api/v1/tenants/:id/exports": {
    summary: "Export this tenant's own data (owner/admin)",
    requestBody: noBody(),
    responses: {
      "200": ok("Tenant view plus member list, stamped with export time. No other tenant and no account secrets; not kill-switch gated and available while suspended, so members can always take their data out.",
        obj(["exportedAt", "tenant", "members"], {
          exportedAt: dateTime(), tenant: tenantView, members: arr(memberView),
        })),
      "403": err("403 PERMISSION_DENIED — owner/admin (tenant:export) only."),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
    },
  },

  "GET /api/v1/tenants/:id/quotas": {
    summary: "Member quota usage for a tenant",
    responses: {
      "200": ok("Current member count against the plan cap.",
        obj(["memberCount", "maxMembers"], {
          memberCount: int({ minimum: 0 }), maxMembers: int({ minimum: 1 }),
        })),
      "404": err("404 TENANT_NOT_FOUND — unknown/closed tenant or non-member."),
    },
  },

  "GET /api/v1/tenants/platform-list": {
    summary: "Platform: list every tenant (operator view, closed included)",
    parameters: [
      queryParam("status", { type: "string" },
        "Exact status filter (draft/pending_review/active/suspended/closed); empty means unfiltered, unknown is 400 VALIDATION_ERROR."),
      queryParam("kind", { type: "string" },
        "Exact tenant-kind filter; empty means unfiltered, unknown is 400 VALIDATION_ERROR."),
      queryParam("limit", { type: "string" },
        "Page size, integer string 1-200, default 50. Strict: non-integer or out of range is 400 VALIDATION_ERROR, never clamped."),
      queryParam("offset", { type: "string" },
        "Offset, integer string >= 0, default 0; invalid is 400 VALIDATION_ERROR."),
    ],
    responses: {
      "200": ok("One page of all tenants (closed included, unlike the caller's own list) with the filtered total. Permission is checked before filter validation, so non-platform callers cannot probe counts or filter validity; reads stay available while the kill switch is off.",
        obj(["tenants", "total", "limit", "offset"], {
          tenants: arr(obj(
            ["id", "slug", "name", "kind", "status", "memberCount",
             "maxMembers", "createdAt", "updatedAt"],
            {
              id: str(),
              slug: tenantView.properties.slug,
              name: str({ description: "Settings displayName." }),
              kind: tenantView.properties.kind,
              status: tenantView.properties.status,
              memberCount: int({ minimum: 0 }),
              maxMembers: int({ minimum: 1 }),
              createdAt: dateTime(), updatedAt: dateTime(),
            })),
          total: int({ minimum: 0, description: "Filtered total before paging." }),
          limit: int({ minimum: 1, maximum: 200 }),
          offset: int({ minimum: 0 }),
        })),
      "400": err("400 VALIDATION_ERROR — unknown status/kind filter or invalid limit/offset."),
      "403": err("403 PERMISSION_DENIED — platform.tenant.read required; tenant membership/ownership confers no platform power."),
    },
  },

});
