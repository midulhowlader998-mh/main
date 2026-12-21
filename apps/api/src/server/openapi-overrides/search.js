/**
 * search core-route OpenAPI schema overrides (8 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  arr,
  bool,
  enumOf,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  num,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- search views -----------------------------------------------------------

const searchResultView = obj(
  ["total", "limit", "offset", "corrections", "facets", "results"],
  {
    total: int({ minimum: 0 }),
    limit: int({
      minimum: 1, maximum: 100,
      description: "Effective limit after truncation/clamping.",
    }),
    offset: int({ minimum: 0 }),
    corrections: arr(obj(["from", "to"], {
      from: str(), to: arr(str()),
    }), {
      description: "Typo expansions applied, per query term.",
    }),
    facets: {
      type: "object",
      additionalProperties: arr(obj(["value", "count"], {
        value: {}, count: int({ minimum: 1 }),
      })),
      description:
        "One entry per requested facet, counted over " +
        "viewer-visible matched documents only.",
    },
    results: arr(obj(
      ["id", "type", "title", "tags", "category", "language", "level",
       "tenantId", "priceMinor", "publishedAt", "score",
       "scoreBreakdown"],
      {
        id: str(), type: str(), title: str(), tags: arr(str()),
        category: nullableStr(), language: str(),
        level: nullableStr(), tenantId: nullableStr(),
        priceMinor: { type: ["integer", "null"], minimum: 0 },
        publishedAt: nullableDateTime(),
        score: num(),
        scoreBreakdown: obj(["relevance", "recency", "reputation"], {
          relevance: num(), recency: num(),
          reputation: num({ minimum: 0, maximum: 1 }),
        }),
      })),
  },
);
const searchRequestFields = {
  query: {
    description:
      "Search text. Wins over q when neither null nor absent; " +
      "absent/null for both means \"\" (browse mode: every " +
      "viewer-visible document matches). A non-string is 400 " +
      "INVALID_QUERY; a stopword/punctuation-only query matches " +
      "nothing, it does not browse.",
  },
  q: { description: "Alias used only when query is absent or null." },
  filters: {
    type: "object",
    properties: {
      type: { description: "Exact type match (compared as sent)." },
      types: {
        type: "array", maxItems: 100, items: str({ minLength: 1 }),
        description: "Type in list; a non-array/null is 400 INVALID_FIELD.",
      },
      category: { description: "Exact category match (compared as sent)." },
      language: { description: "Exact language match (compared as sent)." },
      tenantId: {
        description:
          "Exact tenant match. This only narrows; it never widens " +
          "visibility beyond the viewer.",
      },
      tag: { description: "Document carries this exact tag." },
      tags: {
        type: "array", maxItems: 100, items: str({ minLength: 1 }),
        description: "Document carries every listed tag.",
      },
      level: { description: "Exact level match (compared as sent)." },
      minPriceMinor: {
        description:
          "Compared numerically as sent; documents without a " +
          "price never match a price bound.",
      },
      maxPriceMinor: { description: "Compared numerically as sent." },
      publishedAfter: {
        description:
          "Date.parse-able instant; falsy means no bound, a " +
          "truthy unparseable value is 400 INVALID_FILTER. " +
          "Documents without publishedAt never match.",
      },
      publishedBefore: { description: "Same rules as publishedAfter." },
    },
    description:
      "Only the named filter keys are read; unknown keys are " +
      "ignored by the wiring allowlist (never reach the service).",
  },
  facets: {
    type: "array", maxItems: 10, items: str({ minLength: 1 }),
    description:
      "Absent means [] (null is 400 INVALID_FIELD). Each must be " +
      "one of type/category/language/level/tags/tenantId, else " +
      "400 INVALID_FILTER.",
  },
  limit: {
    description:
      "Coerced, never rejected: absent/null means 20, numeric " +
      "strings parse, fractions truncate, non-numeric means 20, " +
      "then clamped to 1-100.",
  },
  offset: {
    description:
      "Coerced like limit: absent/null/non-numeric means 0, " +
      "fractions truncate, negatives clamp to 0.",
  },
  mode: enumOf(["all", "any"], {
    description:
      "Absent or null means \"all\" (every term must match); " +
      "anything else is 400 INVALID_QUERY.",
  }),
  sort: enumOf(["relevance", "newest", "oldest", "reputation"], {
    description:
      "Absent or null means \"relevance\"; anything else is 400 " +
      "INVALID_QUERY.",
  }),
};

export const SEARCH_OVERRIDES = Object.freeze({
  // ---- search core (Wave 27) ----
  "POST /api/v1/search": {
    summary: "Search public documents (anonymous viewer)",
    requestBody: jsonBody(
      { type: "object", properties: searchRequestFields },
      "Privacy is enforced before ranking, facets, totals and " +
      "corrections: only published public documents are visible " +
      "to this anonymous viewer, and there is no admin bypass."),
    responses: {
      "200": ok("Ranked results with score breakdowns.", searchResultView),
      "400": err("400 INVALID_QUERY (query/mode/sort), INVALID_FILTER (facet or date bound) or INVALID_FIELD (facets/types/tags shape)."),
      "503": err("503 SEARCH_DISABLED — search kill switch is on."),
    },
  },

  "POST /api/v1/search/me": {
    summary: "Search as the caller (own/shared/tenant documents too)",
    requestBody: jsonBody(
      { type: "object", properties: searchRequestFields },
      "Viewer is the session account plus its bound tenant; " +
      "drafts/archived documents are visible to their owner " +
      "only, even here."),
    responses: {
      "200": ok("Ranked results with score breakdowns.", searchResultView),
      "400": err("400 INVALID_QUERY, INVALID_FILTER or INVALID_FIELD."),
      "503": err("503 SEARCH_DISABLED — global or tenant kill switch is on."),
    },
  },

  "GET /api/v1/search/suggest": {
    summary: "Prefix suggestions from public vocabulary",
    parameters: [
      queryParam("prefix", { type: "string" },
        "Prefix text; wins over q. Only its last token is used."),
      queryParam("q", { type: "string" },
        "Alias used only when prefix is absent."),
      queryParam("limit", { type: "string" },
        "Integer text (non-integer is 400 INVALID_QUERY); absent or 0 means 10, clamped to 1-100."),
    ],
    responses: {
      "200": ok("Terms with viewer-visible document counts.",
        obj(["suggestions"], {
          suggestions: arr(obj(["term", "count"], {
            term: str(), count: int({ minimum: 1 }),
          })),
        })),
      "400": err("400 INVALID_QUERY — limit not integer text."),
      "503": err("503 SEARCH_DISABLED — search kill switch is on."),
    },
  },

  "GET /api/v1/search/me/suggest": {
    summary: "Prefix suggestions from caller-visible vocabulary",
    parameters: [
      queryParam("prefix", { type: "string" },
        "Prefix text; wins over q. Only its last token is used."),
      queryParam("q", { type: "string" },
        "Alias used only when prefix is absent."),
      queryParam("limit", { type: "string" },
        "Integer text (non-integer is 400 INVALID_QUERY); absent or 0 means 10, clamped to 1-100."),
    ],
    responses: {
      "200": ok("Terms with caller-visible document counts; " +
        "private documents of others contribute nothing.",
        obj(["suggestions"], {
          suggestions: arr(obj(["term", "count"], {
            term: str(), count: int({ minimum: 1 }),
          })),
        })),
      "400": err("400 INVALID_QUERY — limit not integer text."),
      "503": err("503 SEARCH_DISABLED — global or tenant kill switch is on."),
    },
  },

  "POST /api/v1/search/documents": {
    summary: "Index or replace an own search document",
    requestBody: jsonBody({
      type: "object",
      required: ["id", "title", "type"],
      properties: {
        id: str({
          minLength: 1, maxLength: 200,
          description:
            "Caller-chosen document id. Re-indexing an own id " +
            "replaces it; an id owned by someone else is 409 " +
            "DOCUMENT_ID_TAKEN.",
        }),
        title: str({
          minLength: 1, maxLength: 500,
          description: "Non-empty (whitespace passes), <= 500 chars.",
        }),
        body: str({
          maxLength: 100000,
          description: "Absent means \"\"; null is refused.",
        }),
        type: str({ minLength: 1 }),
        visibility: enumOf(["public", "tenant", "shared", "private"], {
          description:
            "Absent or null defaults to \"private\" (safest). " +
            "\"tenant\" needs a bound tenant context.",
        }),
        status: enumOf(["published", "draft", "archived"], {
          description:
            "Absent or null defaults to \"published\"; " +
            "draft/archived are owner-visible only.",
        }),
        tags: {
          type: "array", maxItems: 50, items: str({ minLength: 1 }),
          description: "Absent means []; null is 400 INVALID_FIELD.",
        },
        sharedWith: {
          type: "array", maxItems: 100, items: str({ minLength: 1 }),
          description:
            "Account ids for \"shared\" visibility. Absent " +
            "means []; null is 400 INVALID_FIELD.",
        },
        category: {
          type: ["string", "null"], minLength: 1,
          description: "Absent or null means none.",
        },
        language: {
          type: ["string", "null"], minLength: 1,
          description:
            "Absent or null is detected from title + body.",
        },
        level: {
          type: ["string", "null"], minLength: 1,
          description: "Absent or null means none.",
        },
        priceMinor: int({
          minimum: 0,
          description: "Absent means no price; null is refused.",
        }),
        publishedAt: {
          description:
            "Date.parse-able instant or null/absent for none; a " +
            "future value is clamped to now (no recency gaming), " +
            "an unparseable value is 400 INVALID_DOCUMENT.",
        },
      },
    }, "Owner, tenant and reputation are forced server-side " +
       "(reputation derived from the caller's real score); " +
       "body fields naming them are ignored."),
    responses: {
      "201": ok("Indexed; the distinct term count of the document.",
        obj(["id", "indexedTerms"], {
          id: str(), indexedTerms: int({ minimum: 0 }),
        })),
      "400": err("400 INVALID_DOCUMENT or INVALID_FIELD (tags/sharedWith shape)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED — tenant-visibility document without a tenant context."),
      "409": err("409 DOCUMENT_ID_TAKEN — id belongs to another owner."),
      "503": err("503 SEARCH_DISABLED — global or tenant kill switch is on."),
    },
  },

  "DELETE /api/v1/search/documents/:id": {
    summary: "Remove an own search document (moderator may remove any)",
    responses: {
      "200": ok("removed is false only when the caller owns " +
        "the id but the document was already gone from the index.",
        obj(["id", "removed"], { id: str(), removed: bool() })),
      "404": err("404 NOT_FOUND — unknown id, or another owner's document (identical)."),
    },
  },

  "GET /api/v1/search/stats": {
    summary: "Search index statistics (audit)",
    responses: {
      "200": ok("Index size and kill-switch state.",
        obj(["documents", "terms", "enabled", "killedTenants"], {
          documents: int({ minimum: 0 }),
          terms: int({ minimum: 0 }),
          enabled: bool(),
          killedTenants: arr(str()),
        })),
    },
  },

  "POST /api/v1/search/kill-switch": {
    summary: "Toggle the search kill switch (global or per tenant)",
    requestBody: jsonBody({
      type: "object",
      required: ["killed"],
      properties: {
        killed: bool(),
        tenantId: {
          description:
            "A non-empty string scopes the toggle to that " +
            "tenant; absent/null/empty/non-string means the " +
            "global switch.",
        },
      },
    }, "No reason is read on this route. Document removal " +
       "keeps working while killed; indexing and searching stop."),
    responses: {
      "200": ok("The scope toggled and whether search is now " +
        "enabled for it (a global kill keeps a tenant disabled " +
        "even after a tenant-level enable).",
        obj(["tenantId", "enabled"], {
          tenantId: nullableStr(), enabled: bool(),
        })),
      "400": err("400 INVALID_FIELD — killed must be a boolean."),
    },
  },


  // ---- steps 136-140 search core ----
  "GET /api/v1/search": {
    summary: "Search content/courses/documents/people (permission-scoped)",
    parameters: [
      queryParam("q", { type: "string" }, "Query, Bangla or English, <=200 chars and <=12 terms."),
      queryParam("type", { type: "string" }, "content|course|document|person only; feed/private-message types are rejected."),
      queryParam("page", { type: "string" }, "Page number."),
      queryParam("pageSize", { type: "string" }, "Page size, capped at 50."),
    ],
    responses: {
      "200": ok("Results, total, facets and screen model; viewer tenant/role from the session. The core index is fed host-side only and is honestly empty until content modules enqueue.", { type: "object", additionalProperties: true }),
      "400": err("400 TYPE_NOT_ALLOWED, QUERY_TOO_LONG or INVALID_PAGE."),
      "401": err("401 UNAUTHENTICATED."),
      "429": err("429 RATE_LIMITED with retryAfterSec."),
    },
  },
  "POST /api/v1/admin/search/reindex": {
    summary: "Platform: reindex search core from the host source",
    requestBody: jsonBody({ type: "object",
      properties: { tenantId: nullableStr() } },
      "No sourcePort is bound: this answers 503 REINDEX_SOURCE_NOT_CONFIGURED and leaves the index untouched."),
    responses: {
      "200": ok("Reindex result after atomic swap.", { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "503": err("503 REINDEX_SOURCE_NOT_CONFIGURED."),
    },
  },
});
