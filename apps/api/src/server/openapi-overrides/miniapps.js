/**
 * miniapps core-route OpenAPI schema overrides (14 operations).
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
  miniSlugField,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  reasonField,
  rejectedProps,
  semverField,
  str,
} from "./helpers.js";


// ---- miniapps views ---------------------------------------------------------

const miniScopes = [
  "user.profile.read", "user.email.read", "user.phone.read",
  "storage.read", "storage.write", "notifications.send",
  "payments.request", "location.coarse", "contacts.read",
  "analytics.read",
];
const miniCategories = [
  "education", "productivity", "finance", "commerce", "health",
  "entertainment", "utility", "social",
];
const miniManifestFields = {
  slug: miniSlugField(
    "3-40 chars, lowercase letter start, no \"--\", no trailing " +
    "\"-\", not reserved (admin/api/app/apps/developer/login/" +
    "miniapps/ops/official/platform/settings/student/support/" +
    "system/www/main)."),
  name: str({
    maxLength: 80,
    description: "Trimmed length 3-80; stored as sent, not trimmed.",
  }),
  description: str({
    maxLength: 500,
    description: "Trimmed length 10-500; stored as sent, not trimmed.",
  }),
  version: semverField("Semver x.y.z with optional -prerelease."),
  minPlatformVersion: semverField(
    "Optional; absent means any platform. Null is refused " +
    "(only absence is optional)."),
  entryUrl: str({
    format: "uri",
    description:
      "Public https URL without credentials (private/loopback " +
      "hosts refused by the SSRF guard).",
  }),
  iconUrl: str({
    format: "uri",
    description: "Optional public https URL; null is refused.",
  }),
  category: enumOf(miniCategories),
  scopes: {
    type: ["array", "null"], uniqueItems: true,
    items: enumOf(miniScopes),
    description:
      "Required scopes; absent or null means []. Unique, known " +
      "scopes only, disjoint from optionalScopes; storage.write " +
      "requires storage.read.",
  },
  optionalScopes: {
    type: ["array", "null"], uniqueItems: true,
    items: enumOf(miniScopes),
    description: "Optional scopes; absent or null means [].",
  },
  privacyPolicyUrl: {
    description:
      "Required public https URL when any requested scope is " +
      "sensitive (user.email.read, user.phone.read, " +
      "payments.request, location.coarse, contacts.read); " +
      "otherwise stored as sent, unvalidated.",
  },
  supportEmail: str({
    format: "email",
    description: "Optional; when present (including null) it must be an email shape.",
  }),
  ...rejectedProps(
    ["filesystem", "fs", "network", "networkHosts", "env", "secrets",
     "shell", "nativeCode"],
    "Sandbox-banned capability: forwarded precisely so manifest " +
    "validation rejects it with 400 INVALID_MANIFEST (even null); " +
    "absent is the only accepted state."),
};
const miniManifestView = obj(
  ["slug", "name", "description", "version", "entryUrl", "category"],
  Object.fromEntries(Object.entries(miniManifestFields).filter(
    ([k]) => !["filesystem", "fs", "network", "networkHosts", "env",
      "secrets", "shell", "nativeCode"].includes(k))),
);
const miniReviewView = {
  type: ["object", "null"],
  required: ["reviewerId", "decision", "reason", "at", "addedScopes"],
  properties: {
    reviewerId: str(),
    decision: enumOf(["approved", "rejected"]),
    reason: {
      description: "As sent (null when absent on an approval).",
    },
    at: dateTime(),
    addedScopes: arr(enumOf(miniScopes), {
      description:
        "Scopes this version adds over the then-published version " +
        "([] when nothing was published).",
    }),
  },
  additionalProperties: false,
};
const miniAppView = obj(
  ["slug", "publisherId", "createdAt", "currentVersion", "killed",
   "versions"],
  {
    slug: str(), publisherId: str(), createdAt: dateTime(),
    currentVersion: {
      type: ["string", "null"],
      description: "Published version, or null when none is published.",
    },
    killed: {
      oneOf: [
        { type: "null" },
        obj(["actorId", "reason", "at"], {
          actorId: str(), reason: {}, at: dateTime(),
        }),
      ],
    },
    versions: arr(obj(["version", "status", "manifest", "review"], {
      version: semverField(),
      status: enumOf(["draft", "submitted", "in_review", "approved",
        "rejected", "published", "yanked"]),
      manifest: miniManifestView,
      review: miniReviewView,
    })),
  },
);
const miniStoreView = obj(
  ["slug", "version", "name", "description", "category", "scopes",
   "optionalScopes", "entryUrl"],
  {
    slug: str(), version: semverField(), name: str(),
    description: str(), category: enumOf(miniCategories),
    scopes: arr(enumOf(miniScopes)),
    optionalScopes: arr(enumOf(miniScopes)),
    entryUrl: str({ format: "uri" }),
  },
);
const miniInstallView = obj(
  ["tenantId", "userId", "slug", "scope", "installedAt",
   "consentHistory", "status", "version", "grantedScopes",
   "installedBy", "uninstalledAt"],
  {
    tenantId: str(), userId: nullableStr(), slug: str(),
    scope: enumOf(["user", "tenant"]),
    installedAt: dateTime(),
    consentHistory: arr(obj(
      ["at", "version", "grantedScopes", "sensitiveScopes"], {
        at: dateTime(), version: semverField(),
        grantedScopes: arr(enumOf(miniScopes)),
        sensitiveScopes: arr(enumOf(miniScopes)),
      })),
    status: enumOf(["active", "uninstalled"]),
    version: semverField(),
    grantedScopes: arr(enumOf(miniScopes)),
    installedBy: str(),
    uninstalledAt: nullableDateTime(),
  },
);
const grantedOptionalField = {
  type: "array", maxItems: 100,
  items: str({ minLength: 1 }),
  description:
    "Optional scopes the user explicitly grants; absent means " +
    "[] (null is 400 INVALID_FIELD). Each must be one the app " +
    "requests as optional, else 400 SCOPE_NOT_REQUESTED. " +
    "Required scopes are granted by installing itself.",
};

export const MINIAPPS_OVERRIDES = Object.freeze({
  // ---- miniapps core (Wave 27) ----
  "GET /api/v1/miniapps/store": {
    summary: "List published mini-apps (public store)",
    parameters: [
      queryParam("category", { type: "string" },
        "Exact category filter; an unknown category matches nothing (never an error)."),
      queryParam("q", { type: "string" },
        "Case-insensitive substring over name + description; wins over query."),
      queryParam("query", { type: "string" },
        "Alias used only when q is absent."),
    ],
    responses: {
      "200": ok("Published, not-killed apps sorted by slug; " +
        "empty while the platform kill switch is on.",
        obj(["apps"], { apps: arr(miniStoreView) })),
    },
  },

  "GET /api/v1/miniapps/store/:slug": {
    summary: "Get one published mini-app (public store)",
    responses: {
      "200": ok("The store view of the published version.", miniStoreView),
      "404": err("404 NOT_FOUND — unknown slug, nothing published, app/platform killed."),
    },
  },

  "GET /api/v1/miniapps/scopes": {
    summary: "List requestable mini-app scopes (public)",
    responses: {
      "200": ok("Every scope with its sensitivity. There is no " +
        "filesystem/network/env/secrets scope — those capabilities " +
        "do not exist in the sandbox.",
        obj(["scopes"], {
          scopes: arr(obj(["name", "sensitive", "description"], {
            name: enumOf(miniScopes), sensitive: bool(),
            description: str(),
          })),
        })),
    },
  },

  "POST /api/v1/miniapps/apps": {
    summary: "Register a mini-app with its first version (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "name", "description", "version", "entryUrl",
        "category"],
      properties: miniManifestFields,
    }, "The manifest; only the named fields are read, except " +
       "sandbox-banned capability fields, which are forwarded so " +
       "validation rejects them loudly. Publisher is forced " +
       "from the session."),
    responses: {
      "201": ok("The app with its draft version.", miniAppView),
      "400": err("400 INVALID_MANIFEST — every manifest rule violation, joined in the message."),
      "409": err("409 DUPLICATE_SLUG — slug taken."),
    },
  },

  "GET /api/v1/miniapps/my/apps": {
    summary: "List own mini-apps with all versions",
    responses: {
      "200": ok("Own apps sorted by slug, drafts and review " +
        "state included.", obj(["apps"], { apps: arr(miniAppView) })),
    },
  },

  "POST /api/v1/miniapps/apps/:slug/versions": {
    summary: "Submit a new version of own mini-app (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "name", "description", "version", "entryUrl",
        "category"],
      properties: miniManifestFields,
    }, "Full manifest again; its slug must equal the path slug " +
       "and its version must exceed every existing version."),
    responses: {
      "201": ok("The app with the new draft version.", miniAppView),
      "400": err("400 INVALID_MANIFEST."),
      "403": err("403 FORBIDDEN — a moderator who is not the publisher (publisher-only in the service)."),
      "404": err("404 NOT_FOUND — unknown slug, or caller is neither publisher nor moderator."),
      "409": err("409 VERSION_IMMUTABLE — that version already exists."),
      "422": err("422 MANIFEST_MISMATCH (slug differs) or VERSION_NOT_NEWER."),
    },
  },

  "POST /api/v1/miniapps/apps/:slug/versions/:version/review": {
    summary: "Review a submitted mini-app version (moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["decision"],
      properties: {
        decision: enumOf(["approved", "rejected"]),
        reason: reasonField(
          "Required truthy for a rejection; stored as sent " +
          "(null when absent on an approval)."),
      },
    }, "Reviewer is forced from the session; the publisher can " +
       "never review their own app."),
    responses: {
      "200": ok("The app; the review record flags scopes added " +
        "over the published version.", miniAppView),
      "400": err("400 INVALID_DECISION or REASON_REQUIRED (rejection without a reason)."),
      "403": err("403 SELF_REVIEW — publisher reviewing their own app."),
      "404": err("404 NOT_FOUND — unknown slug or version."),
      "422": err("422 INVALID_TRANSITION — version not submitted/in_review."),
    },
  },

  "POST /api/v1/miniapps/apps/:slug/versions/:version/publish": {
    summary: "Publish an approved mini-app version (publisher)",
    requestBody: noBody(),
    responses: {
      "200": ok("The app with this version current.", miniAppView),
      "403": err("403 FORBIDDEN — a moderator who is not the publisher."),
      "404": err("404 NOT_FOUND — unknown slug/version, or caller is neither publisher nor moderator."),
      "422": err("422 INVALID_TRANSITION (not approved) or VERSION_NOT_NEWER (not above the current published version)."),
      "503": err("503 APP_KILLED — app is kill-switched."),
    },
  },

  "GET /api/v1/miniapps/installs": {
    summary: "List installs in the session tenant (own + tenant-wide)",
    responses: {
      "200": ok("Active installs only, each sorted by slug.",
        obj(["installs", "tenantInstalls"], {
          installs: arr(miniInstallView),
          tenantInstalls: arr(miniInstallView),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED — switch to a tenant context first."),
    },
  },

  "POST /api/v1/miniapps/installs/:slug": {
    summary: "Install a mini-app for the caller in the session tenant",
    requestBody: jsonBody({
      type: "object",
      properties: { grantedOptionalScopes: grantedOptionalField },
    }, "Pins the current published version and the exact granted " +
       "scopes; consent is recorded in consentHistory."),
    responses: {
      "201": ok("The active install (a reinstall after " +
        "uninstall reuses the record and its consent history).",
        miniInstallView),
      "400": err("400 INVALID_FIELD (grantedOptionalScopes shape) or SCOPE_NOT_REQUESTED."),
      "403": err("403 TENANT_CONTEXT_REQUIRED — no tenant context bound."),
      "404": err("404 NOT_FOUND — unknown slug."),
      "409": err("409 ALREADY_INSTALLED — use upgrade instead."),
      "422": err("422 NOT_PUBLISHED or PLATFORM_TOO_OLD (minPlatformVersion above the platform)."),
      "503": err("503 PLATFORM_KILLED or APP_KILLED — kill switch on."),
    },
  },

  "GET /api/v1/miniapps/installs/:slug": {
    summary: "Get the effective install (own, else tenant-wide)",
    responses: {
      "200": ok("The active install that applies to the caller.",
        miniInstallView),
      "403": err("403 TENANT_CONTEXT_REQUIRED — no tenant context bound."),
      "404": err("404 NOT_FOUND — not installed for this user or tenant."),
    },
  },

  "POST /api/v1/miniapps/installs/:slug/upgrade": {
    summary: "Upgrade own install to the latest published version",
    requestBody: jsonBody({
      type: "object",
      properties: {
        consentToAddedScopes: {
          type: "array", maxItems: 100, items: str({ minLength: 1 }),
          description:
            "Added REQUIRED scopes the user consents to; absent " +
            "means [] (null is 400 INVALID_FIELD). An added " +
            "required scope not named here is 422 " +
            "CONSENT_REQUIRED and the install stays pinned; " +
            "added optional scopes need no consent entry.",
        },
        grantedOptionalScopes: {
          ...grantedOptionalField,
          description:
            "Optional scopes granted on the new version; absent " +
            "means [] — previously granted optional scopes are " +
            "dropped unless re-listed.",
        },
      },
    }, "Own install only: a tenant-wide install does not count " +
       "here (422 NOT_INSTALLED)."),
    responses: {
      "200": ok("The install pinned to the new version, consent recorded.",
        miniInstallView),
      "400": err("400 INVALID_FIELD or SCOPE_NOT_REQUESTED."),
      "403": err("403 TENANT_CONTEXT_REQUIRED — no tenant context bound."),
      "404": err("404 NOT_FOUND — unknown slug."),
      "422": err("422 NOT_INSTALLED, NO_UPDATE (already latest), CONSENT_REQUIRED, NOT_PUBLISHED or PLATFORM_TOO_OLD."),
      "503": err("503 PLATFORM_KILLED or APP_KILLED — kill switch on."),
    },
  },

  "GET /api/v1/miniapps/installs/:slug/can-launch": {
    summary: "Check whether the caller may launch a mini-app",
    responses: {
      "200": ok("Every blocking reason, never a bare yes; " +
        "install is absent only when the app itself is unknown, " +
        "null when not installed.",
        obj(["allowed", "reasons"], {
          allowed: bool(),
          reasons: arr(str()),
          install: {
            oneOf: [{ type: "null" }, miniInstallView],
          },
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED — no tenant context bound."),
    },
  },

  "POST /api/v1/miniapps/installs/:slug/launch": {
    summary: "Launch context + sandbox policy for an installed mini-app",
    requestBody: noBody(
      "No body fields are read. The answer is the launch " +
      "context and the sandbox policy the host must apply " +
      "(cross-origin sandboxed iframe, connect-src 'none', " +
      "bridge-only data access) — not a running app."),
    responses: {
      "200": ok("Launch context with the exact sandbox policy.",
        obj(["slug", "version", "entryUrl", "grantedScopes",
          "sandbox"], {
          slug: str(), version: semverField(),
          entryUrl: str({ format: "uri" }),
          grantedScopes: arr(enumOf(miniScopes)),
          sandbox: obj(
            ["entryOrigin", "iframeSandbox", "contentSecurityPolicy",
             "permissionsPolicy", "referrerPolicy", "grantedScopes",
             "allowedBridgeMethods", "deniedCapabilities",
             "storageNamespace", "secretsExposed",
             "filesystemAccess", "directNetworkAccess"],
            {
              entryOrigin: str(),
              iframeSandbox: { const: "allow-scripts" },
              contentSecurityPolicy: str(),
              permissionsPolicy: str(),
              referrerPolicy: { const: "no-referrer" },
              grantedScopes: arr(enumOf(miniScopes)),
              allowedBridgeMethods: arr(str()),
              deniedCapabilities: arr(str()),
              storageNamespace: str(),
              secretsExposed: { const: false },
              filesystemAccess: { const: false },
              directNetworkAccess: { const: false },
            }),
        })),
      "403": err("403 LAUNCH_DENIED (blocking reasons joined in the message) or TENANT_CONTEXT_REQUIRED."),
    },
  },

});
