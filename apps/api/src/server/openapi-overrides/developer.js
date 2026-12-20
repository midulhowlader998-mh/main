/**
 * developer core-route OpenAPI schema overrides (15 operations).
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
  miniSlugField,
  noBody,
  nullableDateTime,
  obj,
  ok,
  queryParam,
  reasonField,
  semverField,
  str,
} from "./helpers.js";


// ---- developer views --------------------------------------------------------

const devPermissions = [
  "content.read", "content.write", "users.read.basic",
  "payments.charge", "mail.send", "storage.read", "storage.write",
  "network.fetch", "analytics.read",
];
const devPriceField = {
  type: ["object", "null"],
  required: ["amountMinor", "currency"],
  properties: {
    amountMinor: int({ minimum: 0 }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
  },
  description:
    "Absent or null means free/unpriced. Extra keys are stored " +
    "as sent.",
};
const devManifestFields = {
  kind: enumOf(["theme", "plugin"]),
  slug: miniSlugField(
    "3-40 chars, lowercase letter start, no \"--\", no trailing " +
    "\"-\", not reserved (admin/api/app/developer/login/ops/" +
    "plugin/plugins/student/support/theme/themes/www/main/official)."),
  name: str({
    maxLength: 80,
    description: "Trimmed length 3-80; stored as sent, not trimmed.",
  }),
  description: {
    description:
      "Not validated at all: any JSON value (or absence) is " +
      "stored as sent.",
  },
  version: semverField("Semver x.y.z with optional -prerelease."),
  entry: str({
    pattern: "\\.(js|css|json)$",
    description:
      "Relative .js/.css/.json path: no leading \"/\", no \"..\", " +
      "no backslashes.",
  }),
  permissions: {
    type: ["array", "null"], uniqueItems: true,
    items: enumOf(devPermissions),
    description: "Absent or null means []. Unique, known permissions only.",
  },
  networkHosts: {
    description:
      "Required non-empty hostname allowlist (no wildcards) only " +
      "when permissions includes network.fetch; otherwise stored " +
      "as sent, unvalidated.",
  },
  price: devPriceField,
  minPlatformVersion: semverField(
    "Optional; absent means any platform. Null is refused."),
};
const devManifestView = obj(
  ["kind", "slug", "name", "version", "entry"], devManifestFields);
const devListingView = obj(
  ["slug", "kind", "ownerId", "currentVersion", "versions"],
  {
    slug: str(), kind: enumOf(["theme", "plugin"]), ownerId: str(),
    currentVersion: {
      type: ["string", "null"],
      description: "Published version, or null when none is published.",
    },
    versions: arr(obj(["version", "status", "manifest", "review"], {
      version: semverField(),
      status: enumOf(
        ["submitted", "approved", "rejected", "published", "yanked"]),
      manifest: devManifestView,
      review: {
        type: ["object", "null"],
        required: ["reviewerId", "decision", "reason", "at"],
        properties: {
          reviewerId: str(),
          decision: enumOf(["approved", "rejected"]),
          reason: { description: "As sent (null when absent on an approval)." },
          at: dateTime(),
        },
        additionalProperties: false,
      },
    })),
  },
);
const devPublicListingView = obj(
  ["slug", "kind", "currentVersion", "name", "description",
   "permissions", "networkHosts", "price", "minPlatformVersion",
   "canInstall"],
  {
    slug: str(), kind: enumOf(["theme", "plugin"]),
    currentVersion: semverField(), name: str(),
    description: {
      description: "Manifest description as sent; null when absent.",
    },
    permissions: arr(enumOf(devPermissions)),
    networkHosts: {
      type: "array",
      description:
        "Spread of the manifest value (absent means []); only " +
        "validated as hostnames when network.fetch was requested.",
    },
    price: devPriceField,
    minPlatformVersion: {
      type: ["string", "null"],
      description: "Null when the manifest omits it.",
    },
    canInstall: { const: true },
  },
);
const apiKeyScopes = [...devPermissions, "listings.read", "listings.write"];
const apiKeyView = obj(
  ["id", "prefix", "scopes", "createdAt", "expiresAt", "revokedAt"],
  {
    id: str({ format: "uuid" }),
    prefix: str({
      description:
        "Display fragment derived from the key hash, never from " +
        "the secret itself.",
    }),
    scopes: arr(enumOf(apiKeyScopes)),
    createdAt: dateTime(),
    expiresAt: nullableDateTime(),
    revokedAt: nullableDateTime(),
  },
);

export const DEVELOPER_OVERRIDES = Object.freeze({
  // ---- developer core (Wave 27) ----
  "POST /api/v1/developer/register": {
    summary: "Register as a developer (identity from session)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: {
          description:
            "Optional when identity is wired (the wired app): a " +
            "blank/absent/non-string name falls back to the " +
            "account display name.",
        },
        email: {
          description:
            "Ignored when identity is wired — the account email " +
            "is authoritative and a body email is never trusted.",
        },
      },
    }, "The developer id is the session account id; a body id " +
       "is never read."),
    responses: {
      "201": ok("The developer registration.",
        obj(["id", "name", "email", "createdAt"], {
          id: str(), name: str(), email: str({ format: "email" }),
          createdAt: dateTime(),
        })),
      "400": err("400 INVALID_DEVELOPER (no name) or INVALID_EMAIL."),
      "409": err("409 DUPLICATE_DEVELOPER — already registered."),
      "503": err("503 MODULE_DISABLED — registration/module kill switch is off."),
    },
  },

  "GET /api/v1/developer/me": {
    summary: "Get own developer registration",
    responses: {
      "200": ok("The registration.",
        obj(["id", "name", "email", "createdAt"], {
          id: str(), name: str(), email: str({ format: "email" }),
          createdAt: dateTime(),
        })),
      "404": err("404 NOT_FOUND — not registered as a developer."),
    },
  },

  "GET /api/v1/developer/listings": {
    summary: "List published theme/plugin listings (public)",
    parameters: [
      queryParam("kind", { type: "string" },
        "Exact kind filter (\"theme\"/\"plugin\"); any other value matches nothing, never an error."),
    ],
    responses: {
      "200": ok("Listings with a published version, sorted by slug.",
        obj(["listings"], { listings: arr(devPublicListingView) })),
    },
  },

  "GET /api/v1/developer/listings/:slug": {
    summary: "Get one published listing (public)",
    responses: {
      "200": ok("The public listing view.", devPublicListingView),
      "404": err("404 NOT_FOUND — unknown slug, or nothing published (incl. current version yanked with no fallback)."),
    },
  },

  "GET /api/v1/developer/my/listings": {
    summary: "List own listings with all versions",
    responses: {
      "200": ok("Own listings sorted by slug, review state included.",
        obj(["listings"], { listings: arr(devListingView) })),
    },
  },

  "POST /api/v1/developer/listings": {
    summary: "Create a theme/plugin listing (first version submitted)",
    requestBody: jsonBody({
      type: "object",
      required: ["kind", "slug", "name", "version", "entry"],
      properties: devManifestFields,
    }, "The manifest; only the named fields are read. Unlike " +
       "mini-apps there is no draft/submit step: the first " +
       "version lands submitted for review."),
    responses: {
      "201": ok("The listing with its submitted version.", devListingView),
      "400": err("400 INVALID_MANIFEST — every manifest rule violation, joined in the message."),
      "409": err("409 DUPLICATE_SLUG — slug taken."),
      "422": err("422 DEVELOPER_NOT_REGISTERED — register first."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/developer/listings/:slug/versions": {
    summary: "Submit a new version of own listing",
    requestBody: jsonBody({
      type: "object",
      required: ["kind", "slug", "name", "version", "entry"],
      properties: devManifestFields,
    }, "Full manifest again; slug and kind must match the " +
       "listing and the version must exceed every existing one."),
    responses: {
      "201": ok("The listing with the new submitted version.",
        devListingView),
      "400": err("400 INVALID_MANIFEST."),
      "403": err("403 FORBIDDEN — a moderator who is not the owner (owner-only in the service)."),
      "404": err("404 NOT_FOUND — unknown slug, or caller is neither owner nor moderator."),
      "409": err("409 VERSION_IMMUTABLE — that version already exists."),
      "422": err("422 MANIFEST_MISMATCH (slug/kind differs) or VERSION_NOT_NEWER."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/developer/listings/:slug/versions/:version/review": {
    summary: "Review a submitted listing version (moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["decision"],
      properties: {
        decision: enumOf(["approved", "rejected"]),
        reason: reasonField(
          "Required truthy for a rejection; stored as sent " +
          "(null when absent on an approval)."),
      },
    }, "Reviewer is forced from the session; the owner can " +
       "never review their own submission."),
    responses: {
      "200": ok("The listing with the review recorded.", devListingView),
      "400": err("400 INVALID_DECISION or REASON_REQUIRED."),
      "403": err("403 SELF_REVIEW — owner reviewing their own listing."),
      "404": err("404 NOT_FOUND — unknown slug or version."),
      "422": err("422 INVALID_TRANSITION — version not submitted."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/developer/listings/:slug/versions/:version/publish": {
    summary: "Publish an approved listing version (owner)",
    requestBody: noBody(
      "No body fields are read. Publishing sets this version " +
      "current even if a newer version was published before " +
      "(no version-newer check on this route; rollback is the " +
      "explicit form of the same move)."),
    responses: {
      "200": ok("The listing with this version current.", devListingView),
      "403": err("403 FORBIDDEN — a moderator who is not the owner."),
      "404": err("404 NOT_FOUND — unknown slug/version, or caller is neither owner nor moderator."),
      "422": err("422 INVALID_TRANSITION — only approved versions publish."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/developer/listings/:slug/rollback": {
    summary: "Roll the current version back to a published version",
    requestBody: jsonBody({
      type: "object",
      required: ["toVersion"],
      properties: {
        toVersion: str({
          description:
            "Must name a version whose status is published " +
            "(not yanked); a missing version is the same 422, " +
            "not a 404.",
        }),
      },
    }),
    responses: {
      "200": ok("The listing with toVersion current.", devListingView),
      "403": err("403 FORBIDDEN — a moderator who is not the owner."),
      "404": err("404 NOT_FOUND — unknown slug, or caller is neither owner nor moderator."),
      "422": err("422 INVALID_TRANSITION — target missing or not published."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/developer/api-keys": {
    summary: "Issue a developer API key (raw key returned once)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        scopes: {
          type: "array", maxItems: 20, uniqueItems: true,
          items: enumOf(apiKeyScopes),
          description:
            "Absent means [] (null is 400 INVALID_FIELD). " +
            "Unknown scopes and wildcards are 400 INVALID_SCOPE; " +
            "duplicates are refused too.",
        },
        expiresAt: {
          description:
            "Absent or null means no expiry. Otherwise a " +
            "Date.parse-able instant in the future, at most 366 " +
            "days out; stored normalized to ISO. Anything else " +
            "is 400 INVALID_FIELD.",
        },
      },
    }, "Only the key hash is stored. Honest limit: these keys " +
       "are issued, revoked and verified here but are NOT an " +
       "auth path for any route yet — nothing accepts them as " +
       "a session."),
    responses: {
      "201": ok("The key record plus the raw key, shown exactly once.",
        obj([...apiKeyView.required, "key"], {
          ...apiKeyView.properties,
          key: str({ description: "Raw secret; never returned again." }),
        })),
      "400": err("400 INVALID_FIELD (scopes shape / expiresAt) or INVALID_SCOPE."),
      "422": err("422 DEVELOPER_NOT_REGISTERED, or LIMIT_EXCEEDED (20 active keys)."),
      "503": err("503 MODULE_DISABLED — apiKeys/module kill switch is off (revoking stays available)."),
    },
  },

  "GET /api/v1/developer/api-keys": {
    summary: "List own API keys and the grantable scope catalog",
    responses: {
      "200": ok("Own keys (hashes and raw keys never included) " +
        "plus every scope a key may carry.",
        obj(["apiKeys", "scopes"], {
          apiKeys: arr(apiKeyView),
          scopes: arr(enumOf(apiKeyScopes)),
        })),
    },
  },

  "DELETE /api/v1/developer/api-keys/:id": {
    summary: "Revoke an own API key (idempotent)",
    responses: {
      "200": ok("The key record; revoking an already-revoked " +
        "key returns it unchanged.", apiKeyView),
      "404": err("404 NOT_FOUND — unknown id, or another developer's key."),
    },
  },

  "POST /api/v1/developer/api-keys/verify": {
    summary: "Verify a key against the caller's own keys",
    requestBody: jsonBody({
      type: "object",
      properties: {
        key: {
          description:
            "The raw key. A non-string answers ok:false " +
            "reason:\"missing\" against the first own key (or " +
            "\"mismatch\" when the caller has no keys) — never " +
            "an error status.",
        },
        scope: {
          description:
            "Optional exact scope the key must carry; a " +
            "non-string or absent scope is ignored (null). " +
            "Wildcards in a stored record grant nothing.",
        },
      },
    }, "Checks the caller's own keys only, so this cannot probe " +
       "another developer's keys."),
    responses: {
      "200": ok("Verification outcome. id names the matched " +
        "record (also on revoked/expired/scope refusals) and is " +
        "absent on a plain mismatch.",
        obj(["ok"], {
          ok: bool(),
          reason: enumOf(
            ["missing", "mismatch", "revoked", "expired", "scope"]),
          id: str({ format: "uuid" }),
        })),
    },
  },

  "POST /api/v1/developer/revenue-split": {
    summary: "Split an amount between platform and developer",
    requestBody: jsonBody({
      type: "object",
      required: ["amountMinor", "platformBps"],
      properties: {
        amountMinor: int({
          minimum: 0,
          description:
            "Non-negative integer minor units (no upper bound " +
            "is enforced).",
        }),
        platformBps: int({
          minimum: 0, maximum: 10000,
          description: "Platform share in basis points.",
        }),
      },
    }, "Pure calculation: no developer registration needed and " +
       "no money moves. The platform share is rounded; the " +
       "developer keeps the remainder, so the parts always sum " +
       "to amountMinor."),
    responses: {
      "200": ok("The exact split.",
        obj(["platformMinor", "developerMinor"], {
          platformMinor: int({ minimum: 0 }),
          developerMinor: int({ minimum: 0 }),
        })),
      "400": err("400 INVALID_AMOUNT or INVALID_BPS."),
    },
  },

});
