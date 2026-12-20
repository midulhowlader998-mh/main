/**
 * portfolio core-route OpenAPI schema overrides (12 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  bool,
  dateTime,
  err,
  int,
  jsonBody,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  rejectedProps,
  slugListField,
  str,
} from "./helpers.js";


// ---- portfolio ------------------------------------------------------------

const provenanceEnum = {
  type: "string",
  enum: ["self_reported", "platform_verified", "institution_confirmed"],
};
const provenanceProps = rejectedProps(
  ["provenance", "verifiedBy", "verifiedAt", "evidenceRef", "verificationStatus"],
  "Forwarded precisely so the service rejects self-verification: " +
  "provenance other than \"self_reported\", or any non-null " +
  "verifiedBy/verifiedAt/evidenceRef/verificationStatus, is 403 " +
  "PROVENANCE_FORBIDDEN. Absent, null, or provenance " +
  "\"self_reported\" is ignored — owner claims are always self_reported.");
const portfolioOptText = (maxLength, description) => ({
  type: ["string", "null"], maxLength,
  description: description ??
    `Absent, null or "" becomes null; otherwise trimmed, non-empty, <= ${maxLength} chars.`,
});
const linkItem = obj(["kind", "url", "label"], {
  kind: {
    type: "string",
    enum: ["website", "github", "gitlab", "linkedin", "behance",
           "dribbble", "youtube", "blog", "other"],
  },
  url: str({ format: "uri" }), label: nullableStr(),
});
const sectionItem = obj(["key", "visible"], {
  key: { type: "string", enum: ["about", "projects", "cv", "skills", "contact"] },
  visible: bool(),
});
const snapshotProject = obj(
  ["slug", "title", "summary", "description", "role", "skills",
   "liveUrl", "repoUrl", "media", "startDate", "endDate", "current",
   "featured", "provenance"],
  {
    slug: str(), title: str(), summary: nullableStr(),
    description: nullableStr(), role: nullableStr(),
    skills: { type: "array", items: str() },
    liveUrl: nullableStr(), repoUrl: nullableStr(),
    media: {
      type: "array", maxItems: 10,
      items: obj(["url", "fileRef", "alt"], {
        url: nullableStr(), fileRef: nullableStr(), alt: str(),
      }),
    },
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(), featured: bool(), provenance: provenanceEnum,
  },
);
const snapshotCv = obj(
  ["type", "title", "organization", "locationText", "description",
   "highlights", "level", "credentialUrl", "startDate", "endDate",
   "current", "expiresDate", "provenance"],
  {
    type: {
      type: "string",
      enum: ["experience", "education", "certification", "award",
             "publication", "language", "volunteering", "course"],
    },
    title: str(), organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(),
    highlights: { type: "array", items: str() },
    level: nullableStr(), credentialUrl: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    provenance: provenanceEnum,
  },
);
const snapshotSkill = obj(["name", "level", "yearsExperience", "provenance"], {
  name: str(),
  level: { type: "string", enum: ["beginner", "intermediate", "advanced", "expert"] },
  yearsExperience: { type: ["integer", "null"], minimum: 0, maximum: 60 },
  provenance: provenanceEnum,
});
const snapshotContent = obj(
  ["slug", "displayName", "headline", "bio", "locationText",
   "avatarFileRef", "links", "theme", "sections", "contact",
   "projects", "cv", "skills"],
  {
    slug: str(), displayName: str(), headline: nullableStr(),
    bio: nullableStr({
      description: "Null when the about section is hidden, even if a bio exists.",
    }),
    locationText: nullableStr(), avatarFileRef: nullableStr(),
    links: { type: "array", items: linkItem, maxItems: 10 },
    theme: {
      type: "string",
      enum: ["minimal", "classic", "modern", "academic", "creative"],
    },
    sections: {
      type: "array", minItems: 1, maxItems: 5,
      items: { type: "string", enum: ["about", "projects", "cv", "skills", "contact"] },
      description: "Visible section keys only, in owner-chosen order.",
    },
    contact: {
      type: "object",
      properties: { email: str(), phone: str() },
      additionalProperties: false,
      description:
        "Only fields the owner explicitly opted to show (and only " +
        "while the contact section is visible); otherwise empty.",
    },
    projects: { type: "array", items: snapshotProject },
    cv: { type: "array", items: snapshotCv },
    skills: { type: "array", items: snapshotSkill },
  },
);
const portfolioOwn = obj(
  ["id", "ownerId", "slug", "displayName", "headline", "bio",
   "locationText", "avatarFileRef", "contactEmail", "contactPhone",
   "showEmail", "showPhone", "links", "theme", "sections", "status",
   "version", "publishVersion", "publishedSnapshot", "publishHistory",
   "firstPublishedAt", "publishedAt", "suspensionReason",
   "createdAt", "updatedAt"],
  {
    id: str(), ownerId: str(), slug: str(), displayName: str(),
    headline: nullableStr(), bio: nullableStr(),
    locationText: nullableStr(), avatarFileRef: nullableStr(),
    contactEmail: nullableStr(), contactPhone: nullableStr(),
    showEmail: bool(), showPhone: bool(),
    links: { type: "array", items: linkItem, maxItems: 10 },
    theme: snapshotContent.properties.theme,
    sections: { type: "array", items: sectionItem, minItems: 5, maxItems: 5 },
    status: {
      type: "string",
      enum: ["draft", "published", "unpublished", "suspended", "archived"],
    },
    version: int({ minimum: 1 }),
    publishVersion: int({ minimum: 0 }),
    publishedSnapshot: {
      type: ["object", "null"],
      required: ["publishVersion", "contentHash", "publishedAt", "content"],
      properties: {
        publishVersion: int({ minimum: 1 }),
        contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
        publishedAt: dateTime(), content: snapshotContent,
      },
      additionalProperties: false,
      description: "Immutable snapshot frozen at publish; later edits do not leak into it until republish.",
    },
    publishHistory: {
      type: "array",
      items: obj(["publishVersion", "contentHash", "publishedAt", "by"], {
        publishVersion: int({ minimum: 1 }),
        contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
        publishedAt: dateTime(), by: str(),
      }),
    },
    firstPublishedAt: nullableDateTime(), publishedAt: nullableDateTime(),
    suspensionReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const portfolioFields = {
  slug: str({
    minLength: 3, maxLength: 50,
    description:
      "Trimmed and lowercased; 3-50 chars of a-z 0-9 and single " +
      "hyphens, not starting/ending with one. Reserved names (admin, " +
      "cv, portfolio, ...) are 400 RESERVED_SLUG; a taken slug (never " +
      "reused, even after archiving) is 409 SLUG_TAKEN.",
  }),
  displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars." }),
  headline: portfolioOptText(160),
  bio: portfolioOptText(3000),
  locationText: portfolioOptText(120),
  avatarFileRef: portfolioOptText(512),
  contactEmail: {
    type: ["string", "null"], maxLength: 254,
    description: "Absent, null or \"\" means none; otherwise trimmed, lowercased and shape-checked. Private unless showEmail is set and the site is (re)published.",
  },
  contactPhone: {
    type: ["string", "null"], minLength: 6, maxLength: 24,
    description: "Absent, null or \"\" means none; otherwise digits with optional leading + and spaces/parentheses/hyphens. Private unless showPhone is set and the site is (re)published.",
  },
  showEmail: {
    type: ["boolean", "null"],
    description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced. True requires contactEmail.",
  },
  showPhone: {
    type: ["boolean", "null"],
    description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced. True requires contactPhone.",
  },
  links: {
    type: ["array", "null"], maxItems: 10,
    items: {
      type: "object", required: ["url"],
      properties: {
        kind: {
          type: ["string", "null"],
          enum: ["website", "github", "gitlab", "linkedin", "behance",
                 "dribbble", "youtube", "blog", "other", null],
          description: "Absent or null defaults to \"other\"; trimmed and lowercased otherwise.",
        },
        url: str({
          maxLength: 2048,
          description: "Required https URL without embedded credentials; duplicate urls are 400 VALIDATION.",
        }),
        label: portfolioOptText(60),
      },
    },
    description: "Absent or null means []; more than 10 (default limit) is 422 LIMIT_EXCEEDED.",
  },
  theme: {
    type: ["string", "null"],
    enum: ["minimal", "classic", "modern", "academic", "creative", null],
    description: "Absent or null defaults to \"minimal\" on create (on PATCH, null is refused); trimmed and lowercased.",
  },
  sections: {
    type: ["array", "null"], minItems: 1, maxItems: 5,
    items: {
      description:
        "A section key string (\"about\") or { key, visible }; keys " +
        "are trimmed/lowercased, visible absent or null defaults to " +
        "true, a non-boolean visible is 400 VALIDATION.",
    },
    description:
      "Absent or null means all five visible; omitted sections are " +
      "appended hidden, duplicates and an all-hidden set are 400 " +
      "VALIDATION, and an empty array is refused (not a default).",
  },
  idempotencyKey: {
    description:
      "Optional; a falsy value (absent, null, \"\", false) means no " +
      "idempotency. A truthy key must be a string, trimmed, <= 128 " +
      "chars: same key + same payload replays the original result " +
      "(still 201), same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
  },
  ...provenanceProps,
};
const itemProvenanceProps = {
  status: { type: "string", enum: ["draft", "published", "archived"] },
  provenance: provenanceEnum,
  verifiedBy: nullableStr(), verifiedAt: nullableDateTime(),
  evidenceRef: nullableStr(),
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const projectView = obj(
  ["id", "portfolioId", "ownerId", "slug", "title", "summary",
   "description", "role", "skills", "liveUrl", "repoUrl", "media",
   "startDate", "endDate", "current", "featured", "visibility",
   "sortOrder", ...Object.keys(itemProvenanceProps)],
  {
    id: str(), portfolioId: str(), ownerId: str(), slug: str(),
    title: str(), summary: nullableStr(), description: nullableStr(),
    role: nullableStr(),
    skills: { type: "array", items: str(), maxItems: 20 },
    liveUrl: nullableStr(), repoUrl: nullableStr(),
    media: snapshotProject.properties.media,
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(), featured: bool(),
    visibility: { type: "string", enum: ["public", "private"] },
    sortOrder: {
      type: ["integer", "null"], minimum: 0, maximum: 100000,
      description: "Null only after a PATCH that sent sortOrder: null (stored as sent).",
    },
    ...itemProvenanceProps,
  },
);
const cvEntryView = obj(
  ["id", "portfolioId", "ownerId", "type", "title", "organization",
   "locationText", "description", "highlights", "level",
   "credentialId", "credentialUrl", "startDate", "endDate", "current",
   "expiresDate", "visibility", "sortOrder",
   ...Object.keys(itemProvenanceProps)],
  {
    id: str(), portfolioId: str(), ownerId: str(),
    type: snapshotCv.properties.type, title: str(),
    organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(),
    highlights: { type: "array", items: str(), maxItems: 20 },
    level: nullableStr(), credentialId: nullableStr(),
    credentialUrl: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    visibility: { type: "string", enum: ["public", "private"] },
    sortOrder: projectView.properties.sortOrder,
    ...itemProvenanceProps,
  },
);
const skillView = obj(
  ["id", "portfolioId", "ownerId", "name", "level", "yearsExperience",
   "visibility", "provenance", "verifiedBy", "verifiedAt",
   "evidenceRef", "version", "createdAt", "updatedAt"],
  {
    id: str(), portfolioId: str(), ownerId: str(), name: str(),
    level: snapshotSkill.properties.level,
    yearsExperience: { type: ["integer", "null"], minimum: 0, maximum: 60 },
    visibility: { type: "string", enum: ["public", "private"] },
    provenance: provenanceEnum,
    verifiedBy: nullableStr(), verifiedAt: nullableDateTime(),
    evidenceRef: nullableStr(),
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const cvDocEntry = obj(
  ["title", "organization", "locationText", "description", "level",
   "credentialUrl", "credentialId", "startDate", "endDate", "current",
   "expiresDate", "provenance"],
  {
    title: str(), organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(), level: nullableStr(),
    credentialUrl: nullableStr(), credentialId: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: {
      type: ["string", "null"], format: "date",
      description: "Null while current is true.",
    },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    provenance: provenanceEnum,
  },
);
const cvDocument = obj(
  ["basics", "work", "education", "certificates", "awards",
   "publications", "languages", "volunteer", "courses", "skills",
   "projects", "meta"],
  {
    basics: obj(
      ["name", "headline", "summary", "locationText", "email", "phone", "slug", "links"],
      {
        name: str(), headline: nullableStr(), summary: nullableStr(),
        locationText: nullableStr(),
        email: nullableStr({
          description: "Only when the owner opted to show it in the published snapshot; otherwise null.",
        }),
        phone: nullableStr({
          description: "Only when the owner opted to show it in the published snapshot; otherwise null.",
        }),
        slug: str(),
        links: { type: "array", items: linkItem, maxItems: 10 },
      },
    ),
    work: { type: "array", items: cvDocEntry },
    education: { type: "array", items: cvDocEntry },
    certificates: { type: "array", items: cvDocEntry },
    awards: { type: "array", items: cvDocEntry },
    publications: { type: "array", items: cvDocEntry },
    languages: { type: "array", items: cvDocEntry },
    volunteer: { type: "array", items: cvDocEntry },
    courses: { type: "array", items: cvDocEntry },
    skills: { type: "array", items: snapshotSkill },
    projects: {
      type: "array",
      items: obj(
        ["slug", "title", "summary", "role", "skills", "liveUrl",
         "repoUrl", "startDate", "endDate", "current", "provenance"],
        {
          slug: str(), title: str(), summary: nullableStr(),
          role: nullableStr(),
          skills: { type: "array", items: str() },
          liveUrl: nullableStr(), repoUrl: nullableStr(),
          startDate: { type: ["string", "null"], format: "date" },
          endDate: { type: ["string", "null"], format: "date" },
          current: bool(), provenance: provenanceEnum,
        },
      ),
    },
    meta: obj(["source", "generatedAt", "format", "provenanceNote"], {
      source: str({
        description: "published_snapshot_v<N> for the public export — generated from the frozen snapshot, never live drafts.",
      }),
      generatedAt: dateTime(),
      format: { type: "string", const: "json" },
      provenanceNote: str(),
    }),
  },
);

export const PORTFOLIO_OVERRIDES = Object.freeze({
  // ---- portfolio (Wave 26) -------------------------------------------------
  "GET /api/v1/portfolio/public": {
    summary: "Public portfolio directory (published snapshots only)",
    parameters: [
      queryParam("skill", { type: "string" },
        "Normalised like a skill slug (trimmed, lowercased, spaces become hyphens); an invalid value is 400 VALIDATION. Empty is ignored."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over the snapshot's displayName/headline/bio, <= 120 chars; empty is ignored."),
      queryParam("theme", { type: "string" },
        "Trimmed and lowercased theme filter; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 20); non-numeric falls back to 20, but 0 or > 100 is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative or > 100000 is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Published portfolios by slug, from their frozen snapshots; unpublished/draft/private data never appears.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: {
          type: "array",
          items: obj(["slug", "displayName", "headline", "theme", "skills", "projectCount"], {
            slug: str(), displayName: str(), headline: nullableStr(),
            theme: snapshotContent.properties.theme,
            skills: { type: "array", items: str() },
            projectCount: int({ minimum: 0 }),
          }),
        },
      })),
      "400": err("400 VALIDATION — skill/q/theme filter or paging bound."),
    },
  },

  "GET /api/v1/portfolio/public/:slug": {
    summary: "A published portfolio site snapshot by slug",
    responses: {
      "200": ok("The frozen published snapshot (slug in the path is trimmed and lowercased). Later edits, drafts and private items are not in it until the owner republishes; contact details appear only where the owner opted in.", obj(
        ["slug", "publishVersion", "contentHash", "publishedAt",
         ...Object.keys(snapshotContent.properties)],
        {
          slug: str(), publishVersion: int({ minimum: 1 }),
          contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
          publishedAt: dateTime(),
          ...snapshotContent.properties,
        },
      )),
      "404": err("404 NOT_FOUND — no published site at this slug (unpublished existence is not leaked)."),
    },
  },

  "GET /api/v1/portfolio/public/:slug/cv": {
    summary: "Public CV export (structured JSON from the snapshot)",
    responses: {
      "200": ok("The CV document generated from the published snapshot only — no PDF is claimed and no entry is invented. Email/phone are null unless the owner opted to show them.", cvDocument),
      "404": err("404 NOT_FOUND — no published site at this slug."),
    },
  },

  "POST /api/v1/portfolio/portfolios": {
    summary: "Create the caller's portfolio (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "displayName"],
      properties: portfolioFields,
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. One non-archived portfolio per account; contact " +
       "details are private by default."),
    responses: {
      "201": ok("The draft portfolio in the owner's full view (or its idempotent replay).", portfolioOwn),
      "400": err("400 VALIDATION (slug/name/contact/links/sections) or RESERVED_SLUG."),
      "403": err("403 PROVENANCE_FORBIDDEN — owner writes cannot claim verified provenance."),
      "409": err("409 CONFLICT (caller already has a non-archived portfolio), SLUG_TAKEN or IDEMPOTENCY_CONFLICT."),
      "422": err("422 LIMIT_EXCEEDED — more links than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — profile creation kill switch is off."),
    },
  },

  "GET /api/v1/portfolio/my-portfolio": {
    summary: "The caller's portfolio and counted summary",
    responses: {
      "200": ok("The caller's non-archived portfolio (null when none exists — not an error) with counts from recorded rows only.", obj(["portfolio", "summary"], {
        portfolio: {
          anyOf: [portfolioOwn, { type: "null" }],
        },
        summary: {
          anyOf: [
            obj(["ownerId", "portfolio", "source"], {
              ownerId: str(), portfolio: { type: "null" },
              source: { type: "string", const: "recorded_rows_only" },
            }),
            obj(["ownerId", "portfolioId", "slug", "status",
                 "publishVersion", "projects", "cvEntries", "skills", "source"], {
              ownerId: str(), portfolioId: str(), slug: str(),
              status: portfolioOwn.properties.status,
              publishVersion: int({ minimum: 0 }),
              projects: obj(["total", "published", "draft", "verified"], {
                total: int({ minimum: 0 }), published: int({ minimum: 0 }),
                draft: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              cvEntries: obj(["total", "published", "draft", "verified"], {
                total: int({ minimum: 0 }), published: int({ minimum: 0 }),
                draft: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              skills: obj(["total", "verified"], {
                total: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              source: { type: "string", const: "recorded_rows_only" },
            }),
          ],
        },
      })),
    },
  },

  "GET /api/v1/portfolio/portfolios/:id": {
    summary: "Get a portfolio (owner or moderation ops)",
    responses: {
      "200": ok("The portfolio in the owner's full view, snapshot and publish history included.", portfolioOwn),
      "403": err("403 FORBIDDEN — only the owner (or platform.content.moderate ops) can view it."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
    },
  },

  "PATCH /api/v1/portfolio/portfolios/:id": {
    summary: "Edit own portfolio (optimistic version check)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        headline: portfolioOptText(160),
        bio: portfolioOptText(3000),
        locationText: portfolioOptText(120),
        avatarFileRef: portfolioOptText(512),
        contactEmail: portfolioFields.contactEmail,
        contactPhone: portfolioFields.contactPhone,
        links: portfolioFields.links,
        theme: {
          type: "string",
          enum: ["minimal", "classic", "modern", "academic", "creative"],
          description: "Trimmed and lowercased; null is refused on PATCH (no default).",
        },
        sections: portfolioFields.sections,
        slug: str({
          minLength: 3, maxLength: 50,
          description: "Changeable only before first publish; after that any slug field is 409 INVALID_STATE. Trimmed/lowercased, reserved names 400 RESERVED_SLUG.",
        }),
        expectedVersion: {
          description: "Optional optimistic lock: absent or null skips the check; any other value must strictly equal the current version (a string \"1\" never equals 1) or 409 VERSION_CONFLICT.",
        },
        ...provenanceProps,
      },
    }, "Partial update: absent fields keep their values; \"\"/null " +
       "clears optional text/contact fields, links null clears to " +
       "[], sections null resets to all-visible. showEmail/showPhone " +
       "are not read here (see contact-visibility); clearing a " +
       "contact field also turns its show flag off. Edits do not " +
       "change the published snapshot until republish."),
    responses: {
      "200": ok("The updated portfolio in the owner's full view.", portfolioOwn),
      "400": err("400 VALIDATION or RESERVED_SLUG."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 VERSION_CONFLICT, SLUG_TAKEN, or INVALID_STATE (suspended/archived portfolio, or slug change after first publish)."),
      "422": err("422 LIMIT_EXCEEDED — more links than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },

  "POST /api/v1/portfolio/portfolios/:id/publish": {
    summary: "Publish the portfolio site (freezes a snapshot)",
    requestBody: noBody(),
    responses: {
      "200": ok("Publish receipt. Republishing identical content answers unchanged: true with the same publishVersion instead of minting a new snapshot.", obj(
        ["portfolioId", "slug", "publishVersion", "contentHash", "publishedAt", "unchanged"],
        {
          portfolioId: str(), slug: str(),
          publishVersion: int({ minimum: 1 }),
          contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
          publishedAt: dateTime(), unchanged: bool(),
        },
      )),
      "400": err("400 VALIDATION — publishing requires a headline, a bio of at least 40 chars, and at least one published public project or CV entry in a visible section."),
      "403": err("403 FORBIDDEN — only the owner can publish."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 INVALID_STATE — suspended or archived portfolio."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/portfolio/portfolios/:id/projects": {
    summary: "Add a project (draft, self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["title"],
      properties: {
        title: str({ minLength: 3, maxLength: 140, description: "Trimmed, 3-140 chars." }),
        slug: {
          description:
            "Optional project slug (trimmed/lowercased, 3-50 kebab, " +
            "reserved names refused); a falsy value (absent, null, " +
            "\"\") derives one from the title, suffixing -2, -3 on " +
            "collision, while an explicit taken slug is 409 SLUG_TAKEN.",
        },
        summary: portfolioOptText(300),
        description: portfolioOptText(8000),
        role: portfolioOptText(120),
        skills: slugListField(20,
          "Absent or null means []; trimmed, lowercased, spaces " +
          "become hyphens, de-duplicated, at most 20."),
        liveUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise an https URL without embedded credentials, normalised.",
        },
        repoUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise an https URL without embedded credentials, normalised.",
        },
        media: {
          type: ["array", "null"], maxItems: 10,
          items: {
            type: "object", required: ["alt"],
            properties: {
              url: {
                type: ["string", "null"], maxLength: 2048,
                description: "Https URL; exactly one of url/fileRef per item (\"\" counts as absent).",
              },
              fileRef: portfolioOptText(512,
                "Opaque file reference; exactly one of url/fileRef per item (\"\" counts as absent)."),
              alt: str({ minLength: 3, maxLength: 200, description: "Trimmed, 3-200 chars." }),
            },
          },
          description: "Absent or null means []; more than 10 (default limit) is 422 LIMIT_EXCEEDED.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; otherwise a real YYYY-MM-DD calendar date exactly.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; must not precede startDate, and a current project cannot have one.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced.",
        },
        featured: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Absent or null defaults to the current live project count (append).",
        },
        idempotencyKey: portfolioFields.idempotencyKey,
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The draft project, provenance self_reported (or its idempotent replay).", projectView),
      "400": err("400 VALIDATION (bound, dates, media shape, underivable slug) or RESERVED_SLUG."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 SLUG_TAKEN, IDEMPOTENCY_CONFLICT, or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — project or media cap reached (defaults 100 / 10)."),
      "503": err("503 MODULE_DISABLED — projects kill switch is off."),
    },
  },

  "PATCH /api/v1/portfolio/projects/:id": {
    summary: "Edit a project (substantive edits reset verification)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({ minLength: 3, maxLength: 140, description: "Trimmed, 3-140 chars; null is refused." }),
        summary: portfolioOptText(300),
        description: portfolioOptText(8000),
        role: portfolioOptText(120),
        skills: slugListField(20, "Null clears to []; otherwise normalised as on create."),
        liveUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Null or \"\" clears it; otherwise https without credentials.",
        },
        repoUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Null or \"\" clears it; otherwise https without credentials.",
        },
        media: {
          type: ["array", "null"], maxItems: 10,
          items: {
            type: "object", required: ["alt"],
            properties: {
              url: { type: ["string", "null"], maxLength: 2048 },
              fileRef: portfolioOptText(512),
              alt: str({ minLength: 3, maxLength: 200 }),
            },
          },
          description: "Null clears to []; each item needs exactly one of url/fileRef and an alt.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Null or \"\" clears it; otherwise a real YYYY-MM-DD date.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Null or \"\" clears it; date-range rules re-checked against the merged entry.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Null becomes false; a non-boolean is 400 VALIDATION.",
        },
        featured: {
          type: ["boolean", "null"],
          description: "Null becomes false; a non-boolean is 400 VALIDATION.",
        },
        visibility: {
          type: "string", enum: ["public", "private"],
          description: "Trimmed and lowercased; null is refused on PATCH.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Null is stored as null (no default on PATCH).",
        },
        expectedVersion: {
          description: "Optional optimistic lock: absent/null skips it; otherwise must strictly equal the current version or 409 VERSION_CONFLICT.",
        },
        ...provenanceProps,
      },
    }, "Partial update; slug is not read. Changing title/summary/" +
       "description/role/skills/urls/dates on a verified project " +
       "resets its provenance to self_reported."),
    responses: {
      "200": ok("The updated project.", projectView),
      "400": err("400 VALIDATION — field bound, dates, or media shape."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown project id."),
      "409": err("409 VERSION_CONFLICT or INVALID_STATE (archived project, suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — more media than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — projects kill switch is off."),
    },
  },

  "POST /api/v1/portfolio/portfolios/:id/skills": {
    summary: "Add a skill (self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({
          description: "Normalised to a slug (trimmed, lowercased, spaces become hyphens, <= 40 chars); a duplicate normalised name is 409 CONFLICT.",
        }),
        level: {
          type: ["string", "null"],
          enum: ["beginner", "intermediate", "advanced", "expert", null],
          description: "Absent or null defaults to \"intermediate\"; trimmed and lowercased otherwise.",
        },
        yearsExperience: {
          type: ["integer", "null"], minimum: 0, maximum: 60,
          description: "Absent or null means unstated.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The skill, provenance self_reported until a non-owner verifier stamps it.", skillView),
      "400": err("400 VALIDATION — name/level/years/visibility bound."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 CONFLICT (skill already exists) or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — skill cap reached (default 50)."),
      "503": err("503 MODULE_DISABLED — cv kill switch is off."),
    },
  },

  "POST /api/v1/portfolio/portfolios/:id/cv-entries": {
    summary: "Add a CV entry (draft, self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["type", "title"],
      properties: {
        type: {
          type: "string",
          enum: ["experience", "education", "certification", "award",
                 "publication", "language", "volunteering", "course"],
          description: "Trimmed and lowercased server-side; null is refused.",
        },
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        organization: portfolioOptText(160),
        locationText: portfolioOptText(120),
        description: portfolioOptText(4000),
        highlights: slugListField(20,
          "Absent or null means []; entries are slug-normalised " +
          "(trimmed, lowercased, spaces become hyphens — free-text " +
          "sentences do not survive as written), at most 20."),
        level: portfolioOptText(40,
          "Absent, null or \"\" means none; required (truthy) for language entries."),
        credentialId: portfolioOptText(120),
        credentialUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise https without embedded credentials.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; otherwise a real YYYY-MM-DD date.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; must not precede startDate, and a current entry cannot have one.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION.",
        },
        expiresDate: {
          type: ["string", "null"], format: "date",
          description: "Certifications only; absent/null/\"\" means none, otherwise a real YYYY-MM-DD date not before startDate.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Absent or null defaults to the current live entry count (append).",
        },
        idempotencyKey: portfolioFields.idempotencyKey,
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The draft CV entry, provenance self_reported (or its idempotent replay).", cvEntryView),
      "400": err("400 VALIDATION — type/title bound, dates, expiresDate on a non-certification, language without level."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 IDEMPOTENCY_CONFLICT or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — CV entry cap reached (default 100)."),
      "503": err("503 MODULE_DISABLED — cv kill switch is off."),
    },
  },

});
