/**
 * site-builder core-route OpenAPI schema overrides (16 operations).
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
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- site-builder views ---------------------------------------------------

const siteTemplateKinds = [
  "blog", "portfolio", "company", "landing-page", "jobs", "directory",
  "classified-digital", "booking", "membership", "podcast", "wiki",
  "helpdesk", "newsletter", "digital-store", "online-event",
  "documentation",
];
const siteRoles = ["owner", "admin", "editor", "author", "viewer"];
const siteSlugField = str({
  minLength: 3, maxLength: 63, pattern: "^[a-z][a-z0-9-]{2,62}$",
  description:
    "Lowercase slug starting with a letter, no \"--\", no trailing " +
    "\"-\", not reserved (admin/api/app/www/login/ops/support/main/" +
    "official/developer/themes/plugins/student/billing/wallet). " +
    "Never lowercased or slugified server-side; a taken slug is " +
    "409 DUPLICATE_SLUG.",
});
const seoField = {
  type: ["object", "null"],
  properties: {
    title: str({ maxLength: 70 }),
    description: str({ maxLength: 200 }),
    canonicalUrl: str({ format: "uri", description: "https URL, <= 2048 chars." }),
    ogImage: str({ format: "uri", description: "https URL, <= 2048 chars." }),
    noindex: bool(),
  },
  description:
    "Absent or null means none. Known keys are validated as shown; " +
    "unknown keys are stored as sent.",
};
const siteSettingsView = {
  type: "object",
  description:
    "Starts as { commentsEnabled: false, searchIndexable: true }; " +
    "PATCH merges arbitrary keys/values into it, so no key or " +
    "value type is guaranteed after an update.",
};
const siteDomainView = {
  type: ["object", "null"],
  required: ["hostname", "status", "txtName", "attachedAt", "verifiedAt"],
  properties: {
    hostname: str(),
    status: enumOf(["pending_dns", "verified"]),
    txtName: str({ description: "\"_site-verify.<hostname>\"." }),
    txtValue: str({
      description:
        "DNS TXT proof token. Present for the owner (and in the " +
        "attach/verify responses); stripped for non-owner members.",
    }),
    attachedAt: dateTime(),
    verifiedAt: nullableDateTime(),
  },
  additionalProperties: false,
};
const publicSiteView = obj(
  ["id", "slug", "name", "templateKind", "locale", "timezone",
   "audienceMinAge", "status", "homepagePageId", "settings", "domain",
   "createdAt", "updatedAt"],
  {
    id: str(), slug: str(), name: str(),
    templateKind: enumOf(siteTemplateKinds),
    locale: {
      description:
        "Stored exactly as sent at create/PATCH (default \"en\" " +
        "only when absent; null or a non-string is stored, never " +
        "validated or coerced).",
    },
    timezone: {
      description:
        "Stored exactly as sent (default \"UTC\" only when absent; " +
        "not checked against the IANA list).",
    },
    audienceMinAge: int({ minimum: 18, maximum: 60 }),
    status: enumOf(["draft", "published", "suspended", "archived"]),
    homepagePageId: nullableStr(),
    settings: siteSettingsView,
    domain: {
      description:
        "Null unless a domain is verified, in which case exactly " +
        "{ hostname, status: \"verified\" } — a pending domain and " +
        "its TXT token never appear publicly.",
      oneOf: [
        { type: "null" },
        obj(["hostname", "status"], {
          hostname: str(), status: { const: "verified" },
        }),
      ],
    },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const memberSiteView = obj(
  ["id", "ownerId", "slug", "name", "templateKind", "locale", "timezone",
   "audienceMinAge", "status", "members", "homepagePageId", "domain",
   "settings", "createdAt", "updatedAt", "myRole"],
  {
    ...publicSiteView.properties,
    ownerId: str(),
    members: {
      type: "object",
      additionalProperties: enumOf(siteRoles.slice(1)),
      description:
        "accountId -> site role. The real roster only for " +
        "admin/owner; {} for editor/author/viewer.",
    },
    domain: siteDomainView,
    suspension: obj(["by", "reason", "at"], {
      by: str(), reason: {}, at: dateTime(),
    }),
    statusBeforeSuspension: enumOf(
      ["draft", "published", "suspended", "archived"]),
    myRole: enumOf(siteRoles),
  },
);
const entryView = obj(
  ["id", "siteId", "typeSlug", "title", "slug", "fields", "terms",
   "visibility", "seo", "parentId", "status", "authorId", "publishAt",
   "publishedAt", "revisions", "createdAt", "updatedAt"],
  {
    id: str(), siteId: str(), typeSlug: str(), title: str(), slug: str(),
    fields: {
      type: "object",
      description:
        "Values keyed by the content type's field slugs, validated " +
        "per field definition (unknown keys refused).",
    },
    terms: {
      type: ["object", "null"],
      additionalProperties: arr(str()),
      description:
        "taxonomySlug -> term slugs. Null when explicitly sent as " +
        "null at create (absent defaults to {}).",
    },
    visibility: enumOf(["public", "members", "private"]),
    seo: seoField,
    parentId: {
      description:
        "Parent entry id for hierarchical types; falsy values " +
        "(absent/null/\"\"/0/false) are stored as sent and mean none.",
    },
    status: enumOf(
      ["draft", "in_review", "scheduled", "published", "archived"]),
    authorId: str(),
    publishAt: {
      description:
        "Scheduled publish instant as sent on the publish " +
        "transition (Date.parse-checked, stored unnormalized); " +
        "null otherwise.",
    },
    publishedAt: nullableDateTime(),
    revisions: arr(obj(["at", "by", "title", "fields", "terms", "seo"], {
      at: dateTime(), by: str(), title: str(),
      fields: { type: "object" },
      terms: { type: ["object", "null"] },
      seo: seoField,
    })),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const pageView = obj(
  ["id", "siteId", "slug", "title", "blocks", "seo", "status",
   "createdAt", "updatedAt"],
  {
    id: str(), siteId: str(), slug: str(), title: str(),
    blocks: arr(obj(["type", "props"], {
      type: enumOf([
        "hero", "heading", "paragraph", "image", "gallery",
        "video-embed", "cta", "features", "pricing", "testimonial",
        "faq", "form", "content-list", "podcast-player",
        "booking-widget", "membership-gate", "helpdesk-search",
        "wiki-nav", "job-list", "directory-search", "classified-list",
        "divider", "spacer", "columns", "quote", "code", "table",
        "countdown", "stats", "team", "download", "embed",
        "logo-cloud", "contact-card",
      ]),
      props: {
        type: "object",
        description:
          "Per-type props validated at write time (required keys, " +
          "https URLs, item bounds; raw HTML / on* keys / " +
          "javascript: URLs refused). Stored as sent.",
      },
    })),
    seo: seoField,
    status: enumOf(["draft", "published", "archived"]),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

export const SITE_BUILDER_OVERRIDES = Object.freeze({
  // ---- site-builder core (Wave 27) ----
  "GET /api/v1/site-builder/templates": {
    summary: "List site templates (public)",
    responses: {
      "200": ok("Every template kind with its scaffolding slugs.", obj(
        ["templates"], {
          templates: arr(obj(
            ["kind", "label", "description", "contentTypes",
             "taxonomies", "pages"],
            {
              kind: enumOf(siteTemplateKinds), label: str(),
              description: str(),
              contentTypes: arr(str()), taxonomies: arr(str()),
              pages: arr(str()),
            })),
        })),
    },
  },

  "POST /api/v1/site-builder/sites": {
    summary: "Create a site from a template (draft; owner from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "name", "templateKind"],
      properties: {
        slug: siteSlugField,
        name: str({
          maxLength: 100,
          description: "Trimmed length 2-100; stored trimmed.",
        }),
        templateKind: enumOf(siteTemplateKinds, {
          description:
            "Digital-only kinds only; a forbidden kind (dating, " +
            "gambling, real-estate, ...) or unknown kind is 400 " +
            "UNKNOWN_TEMPLATE.",
        }),
        locale: {
          description:
            "Absent defaults to \"en\"; any other value (including " +
            "null) is stored exactly as sent, never validated.",
        },
        timezone: {
          description:
            "Absent defaults to \"UTC\"; any other value is stored " +
            "exactly as sent, never validated.",
        },
        audienceMinAge: int({
          minimum: 18, maximum: 60,
          description:
            "Absent defaults to 18; null is refused (defaults " +
            "apply to absence only).",
        }),
      },
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. The template's taxonomies, content types, pages " +
       "(all draft) and main menu are scaffolded; the site itself " +
       "starts draft."),
    responses: {
      "201": ok("The draft site in the member view (myRole owner).",
        memberSiteView),
      "400": err("400 INVALID_SLUG, INVALID_SITE (name), INVALID_AUDIENCE or UNKNOWN_TEMPLATE."),
      "409": err("409 DUPLICATE_SLUG — site slug already taken."),
      "422": err("422 LIMIT_EXCEEDED — sites-per-owner limit (20) reached."),
      "503": err("503 MODULE_DISABLED — siteCreation/module kill switch is off."),
    },
  },

  "GET /api/v1/site-builder/my/sites": {
    summary: "List sites the caller belongs to",
    responses: {
      "200": ok("Member-view sites sorted by slug; the member " +
        "roster and suspension internals are redacted by role.",
        obj(["sites"], { sites: arr(memberSiteView) })),
    },
  },

  "GET /api/v1/site-builder/sites/:id": {
    summary: "Get a published site (public view)",
    responses: {
      "200": ok("The public site view; a pending domain never appears.",
        publicSiteView),
      "404": err("404 NOT_FOUND — unknown id, or the site is not published (draft/suspended/archived look identical)."),
    },
  },

  "PATCH /api/v1/site-builder/sites/:id": {
    summary: "Update site settings (admin/owner; slug immutable)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({
          maxLength: 100,
          description: "Trimmed length 2-100; stored trimmed.",
        }),
        locale: { description: "Stored exactly as sent, never validated." },
        timezone: { description: "Stored exactly as sent, never validated." },
        settings: {
          type: ["object", "null"],
          description:
            "Merged key-by-key into the current settings (null " +
            "merges nothing and succeeds; an array or primitive " +
            "is 400 INVALID_SITE).",
        },
        slug: str({
          description:
            "Sending the current slug is a no-op; any different " +
            "value is 422 IMMUTABLE_SLUG.",
        }),
      },
    }, "Partial update; only the named fields are read. Fields " +
       "apply in name/locale/timezone/settings order before the " +
       "slug check, so a refused slug change does not roll back " +
       "the other fields sent with it."),
    responses: {
      "200": ok("The updated site in the member view.", memberSiteView),
      "400": err("400 INVALID_SITE — name bounds or settings not an object."),
      "403": err("403 FORBIDDEN — member below admin."),
      "404": err("404 NOT_FOUND — unknown site, or caller is not a member."),
      "422": err("422 IMMUTABLE_SLUG — slug differs from the current one."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/members": {
    summary: "Add or re-role a site member (admin/owner)",
    requestBody: jsonBody({
      type: "object",
      required: ["userId", "role"],
      properties: {
        userId: {
          description:
            "Account id to add; must be truthy and not the owner. " +
            "When identity is wired, an unknown account is 404 " +
            "ACCOUNT_NOT_FOUND (checked only for admin/owner callers).",
        },
        role: enumOf(siteRoles.slice(1), {
          description: "\"owner\" is refused; ownership never transfers here.",
        }),
      },
    }, "Upsert: naming an existing member changes their role. " +
       "No invite/consent step exists on this route."),
    responses: {
      "200": ok("The site in the member view, roster included.",
        memberSiteView),
      "400": err("400 INVALID_MEMBER (missing/owner userId) or INVALID_ROLE."),
      "403": err("403 FORBIDDEN — member below admin."),
      "404": err("404 NOT_FOUND (unknown site / non-member caller) or ACCOUNT_NOT_FOUND (unknown userId)."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/publish": {
    summary: "Publish a site (admin/owner; homepage must be published)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published site in the member view.", memberSiteView),
      "403": err("403 FORBIDDEN — member below admin."),
      "404": err("404 NOT_FOUND — unknown site, or caller is not a member."),
      "422": err("422 HOMEPAGE_REQUIRED (no published homepage page — template pages start draft) or INVALID_TRANSITION (suspended/archived site)."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/domain": {
    summary: "Attach a custom domain (owner; stays pending_dns)",
    requestBody: jsonBody({
      type: "object",
      required: ["domain"],
      properties: {
        domain: str({
          maxLength: 253,
          pattern: "^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}$",
          description:
            "Lowercase hostname only (uppercase is refused, never " +
            "lowercased). Attaching never verifies: the response " +
            "carries the DNS TXT token to publish.",
        }),
      },
    }),
    responses: {
      "201": ok("The pending domain with its TXT proof token.",
        siteDomainView),
      "400": err("400 INVALID_DOMAIN — not a lowercase hostname."),
      "403": err("403 FORBIDDEN — only the owner attaches a domain."),
      "404": err("404 NOT_FOUND — unknown site, or caller is not a member."),
      "409": err("409 DOMAIN_TAKEN — hostname already verified on another site."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/domain/verify": {
    summary: "Verify the attached domain via DNS TXT (owner)",
    requestBody: noBody(
      "No body fields are read. The wired app injects no DNS " +
      "checker, so today this answers 503 and the domain stays " +
      "pending_dns — verification is never assumed."),
    responses: {
      "200": ok("The domain after the check: verified, or still " +
        "pending_dns when the TXT record does not match (a " +
        "mismatch is a 200, not an error).", siteDomainView),
      "403": err("403 FORBIDDEN — only the site owner verifies."),
      "404": err("404 NOT_FOUND — unknown site, non-member caller, or (with a checker wired) no domain attached."),
      "503": err("503 DOMAIN_CHECKER_NOT_CONFIGURED — no DNS checker wired (the current default)."),
    },
  },

  "GET /api/v1/site-builder/sites/:id/entries": {
    summary: "List published public entries of a published site",
    parameters: [
      queryParam("typeSlug", { type: "string" },
        "Only entries of this content type."),
      queryParam("taxonomy", { type: "string" },
        "With termSlug, only entries carrying that term; alone it filters nothing."),
      queryParam("termSlug", { type: "string" },
        "With taxonomy, only entries carrying that term."),
      queryParam("search", { type: "string" },
        "Case-insensitive substring over title and string field values."),
      queryParam("sort", { type: "string" },
        "\"title\" or \"oldest\"; absent or any other value means newest first (never an error)."),
      queryParam("limit", { type: "string" },
        "Integer text (non-integer is 400 INVALID_QUERY); absent means 20, clamped to 1-100."),
      queryParam("offset", { type: "string" },
        "Integer text (non-integer is 400 INVALID_QUERY); absent means 0."),
    ],
    responses: {
      "200": ok("Total plus the page of entries (published + " +
        "public visibility only on this public route).",
        obj(["total", "items"], {
          total: int({ minimum: 0 }), items: arr(entryView),
        })),
      "400": err("400 INVALID_QUERY — limit/offset not integer text."),
      "404": err("404 NOT_FOUND — unknown site, or site not published."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/entries": {
    summary: "Create an entry (author+; starts draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["typeSlug", "title"],
      properties: {
        typeSlug: str({
          description: "Content type slug on this site; unknown is 404 NOT_FOUND.",
        }),
        title: str({
          maxLength: 200,
          description: "Trimmed length 1-200; stored trimmed.",
        }),
        slug: {
          type: ["string", "null"],
          maxLength: 63, pattern: "^[a-z][a-z0-9-]{0,62}$",
          description:
            "Absent/null derives from the title and is made " +
            "unique with -2/-3 suffixes; an explicit slug must " +
            "be free within the type (409 DUPLICATE_SLUG) and is " +
            "never rewritten.",
        },
        fields: {
          type: "object",
          description:
            "Field values validated against the content type " +
            "(required fields, types, bounds, digital-only " +
            "delivery-type); unknown keys are refused. Absent " +
            "means {}; null is refused.",
        },
        terms: {
          type: ["object", "null"],
          additionalProperties: arr(str()),
          description:
            "taxonomySlug -> existing term slugs, only for " +
            "taxonomies attached to the type. Absent means {}; " +
            "null is stored as null.",
        },
        visibility: enumOf(["public", "members", "private"], {
          description: "Absent defaults to \"public\"; null is refused.",
        }),
        seo: seoField,
        parentId: {
          description:
            "Parent entry id, hierarchical types only; falsy " +
            "means none and is stored as sent.",
        },
      },
    }, "Only the named fields are read; author/status fields " +
       "are ignored — every entry starts draft."),
    responses: {
      "201": ok("The draft entry.", entryView),
      "400": err("400 INVALID_ENTRY (title/visibility/field/term/seo validation) or INVALID_SLUG."),
      "403": err("403 FORBIDDEN — member below author."),
      "404": err("404 NOT_FOUND — unknown site/type/parent, or non-member caller."),
      "409": err("409 DUPLICATE_SLUG — explicit slug taken within the type."),
      "422": err("422 LIMIT_EXCEEDED (entries per site) or NOT_HIERARCHICAL (parentId on a flat type)."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "GET /api/v1/site-builder/entries/:entryId": {
    summary: "Get a published public entry (public)",
    responses: {
      "200": ok("The entry, revisions included.", entryView),
      "404": err("404 NOT_FOUND — unknown entry, site/entry not published, or visibility not public (all identical)."),
    },
  },

  "PATCH /api/v1/site-builder/entries/:entryId": {
    summary: "Update an entry (own entry for authors, any for editors+)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({
          maxLength: 200,
          description: "Trimmed length 1-200; stored trimmed.",
        }),
        fields: {
          type: "object",
          description:
            "Replaces the whole fields object (revalidated); " +
            "absent keeps the current values.",
        },
        terms: {
          type: "object", additionalProperties: arr(str()),
          description: "Replaces the whole terms object; absent keeps it.",
        },
        seo: seoField,
        visibility: enumOf(["public", "members", "private"]),
      },
    }, "Partial update; slug/type/status are not read. Every " +
       "update appends the prior title/fields/terms/seo to " +
       "revisions."),
    responses: {
      "200": ok("The updated entry with its revision history.", entryView),
      "400": err("400 INVALID_ENTRY — title/visibility/field/term/seo validation."),
      "403": err("403 FORBIDDEN — author editing another author's entry, or member below author."),
      "404": err("404 NOT_FOUND — unknown entry, or caller is not a site member."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/entries/:entryId/transition": {
    summary: "Transition an entry (submit/reject/publish/unpublish/archive/restore)",
    requestBody: jsonBody({
      type: "object",
      required: ["action"],
      properties: {
        action: enumOf(["submit", "reject", "publish", "unpublish",
          "archive", "restore"], {
          description:
            "submit draft->in_review (author, own entry); reject " +
            "in_review->draft (editor+); publish " +
            "draft/in_review/scheduled->published or scheduled " +
            "(editor+); unpublish published/scheduled->draft " +
            "(editor+); archive ->archived (editor+, or the " +
            "author); restore archived->draft (editor+).",
        }),
        publishAt: {
          description:
            "Publish only: a future Date.parse-able instant " +
            "schedules instead of publishing now; past/absent/" +
            "null publishes immediately. Stored as sent; ignored " +
            "by every other action.",
        },
      },
    }),
    responses: {
      "200": ok("The entry in its new status.", entryView),
      "400": err("400 INVALID_ACTION (unknown action) or INVALID_ENTRY (unparseable publishAt)."),
      "403": err("403 FORBIDDEN — role too low for this action, or not the entry's author."),
      "404": err("404 NOT_FOUND — unknown entry, or caller is not a site member."),
      "422": err("422 INVALID_TRANSITION — action not allowed from the current status."),
      "503": err("503 MODULE_DISABLED — publishing/module kill switch is off."),
    },
  },

  "POST /api/v1/site-builder/sites/:id/pages": {
    summary: "Create a page from blocks (editor+; starts draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "title"],
      properties: {
        slug: str({
          maxLength: 63, pattern: "^[a-z][a-z0-9-]{0,62}$",
          description:
            "Page slug (reserved site names allowed here); taken " +
            "is 409 DUPLICATE_SLUG.",
        }),
        title: str({
          maxLength: 200,
          description: "Trimmed length 1-200; stored trimmed.",
        }),
        blocks: {
          type: ["array", "null"], maxItems: 100,
          items: obj(["type", "props"], {
            type: str(), props: { type: "object" },
          }),
          description:
            "Block tree (max 100 blocks, nesting depth 3) " +
            "validated per block type; absent or null means []. " +
            "Raw HTML, on* keys and javascript: URLs are refused.",
        },
        seo: seoField,
        homepage: {
          description:
            "Truthy makes this page the site homepage; absent/" +
            "falsy leaves the homepage unchanged.",
        },
      },
    }, "Only the named fields are read; status is not — pages " +
       "start draft."),
    responses: {
      "201": ok("The draft page.", pageView),
      "400": err("400 INVALID_PAGE (slug/title/seo) or INVALID_BLOCKS."),
      "403": err("403 FORBIDDEN — member below editor."),
      "404": err("404 NOT_FOUND — unknown site, or caller is not a member."),
      "409": err("409 DUPLICATE_SLUG — page slug taken on this site."),
      "422": err("422 LIMIT_EXCEEDED — pages per site limit (500)."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "GET /api/v1/site-builder/sites/:id/render/:pageSlug": {
    summary: "Render a published page (block tree + escaped HTML)",
    responses: {
      "200": ok("Resolved block tree (dynamic lists carry " +
        "public entries only; a locked membership-gate carries " +
        "no content) plus escaped HTML for basic blocks — " +
        "interactive blocks are placeholders, never fake markup.",
        obj(["site", "page", "blocks", "menus", "html"], {
          site: obj(["id", "slug", "name", "locale"], {
            id: str(), slug: str(), name: str(), locale: {},
          }),
          page: obj(["slug", "title", "seo"], {
            slug: str(), title: str(), seo: seoField,
          }),
          blocks: arr({
            type: "object",
            required: ["type", "props"],
            properties: {
              type: str(),
              props: { type: "object" },
              resolved: obj(["typeSlug", "total", "items"], {
                typeSlug: str(), total: int({ minimum: 0 }),
                items: arr(obj(
                  ["id", "slug", "title", "fields", "terms"], {
                    id: str(), slug: str(), title: str(),
                    fields: { type: "object" },
                    terms: { type: ["object", "null"] },
                  })),
              }),
              locked: { const: true },
              columns: { type: "array", items: { type: "array" } },
            },
            additionalProperties: false,
          }),
          menus: arr(obj(["slug", "label", "items"], {
            slug: str(), label: str(), items: { type: "array" },
          })),
          html: str(),
        })),
      "404": err("404 NOT_FOUND — unknown site/page, site not published, or page not published."),
      "503": err("503 SITE_SUSPENDED (suspended site) or MODULE_DISABLED (publicRendering kill switch)."),
    },
  },

});
