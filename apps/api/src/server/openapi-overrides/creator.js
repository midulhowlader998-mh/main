/**
 * creator core-route OpenAPI schema overrides (13 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  bool,
  dateTime,
  deliveryModeField,
  digitalOnlyProps,
  err,
  int,
  isoCoercedField,
  jsonBody,
  languageListField,
  minorField,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  rejectedProps,
  slugListField,
  str,
  upperCurrencyField,
} from "./helpers.js";


// ---- creator --------------------------------------------------------------

const creatorCategories = [
  "education", "language-learning", "programming", "design", "writing",
  "music", "video", "photography-digital", "business", "finance-education",
  "health-education", "science", "history", "religion-and-culture",
  "comedy", "news-and-commentary", "technology", "art-digital",
  "cooking-education", "career", "exam-preparation", "children-education",
];
const contentKinds = [
  "article", "video", "audio", "podcast-episode", "ebook", "course-lesson",
  "digital-download", "template", "software", "image-set",
  "live-session-recording",
];
const creatorPhysical = {
  ...digitalOnlyProps([
    "shippingAddress", "deliveryAddress", "postalAddress", "address",
    "location", "onSite", "inPerson", "physicalDelivery", "shipping",
    "meetInPerson", "siteVisit", "travelRequired", "inventory", "stockCount",
  ]),
  deliveryMode: deliveryModeField,
};
const creatorSecretProps = rejectedProps(
  ["accountNumber", "cardNumber", "iban", "routingNumber", "pin",
   "password", "otp", "secret", "privateKey"],
  "Raw payout secret: any non-null value is forwarded precisely so " +
  "the service rejects it with 400 RAW_SECRET_REJECTED; absent or " +
  "null is ignored. Only tokenised destinationRef values are accepted.");
const profileProps = {
  id: str(), handle: str({ pattern: "^[a-z0-9][a-z0-9_-]{2,29}$" }),
  displayName: str(), bio: nullableStr(),
  categories: { type: "array", items: { type: "string", enum: creatorCategories }, maxItems: 5 },
  languages: { type: "array", items: str(), maxItems: 10 },
  status: { type: "string", enum: ["draft", "active", "suspended", "closed"] },
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const profileOwn = obj(
  [...Object.keys(profileProps), "ownerId", "payoutEligibility",
   "payoutEligibilityRef", "payoutEligibilityReason", "suspendedReason",
   "closedReason"],
  {
    ...profileProps, ownerId: str(),
    payoutEligibility: {
      type: "string", enum: ["not_verified", "verified", "rejected"],
      description: "KYC state set only by ops; a creator can never mark themselves verified.",
    },
    payoutEligibilityRef: nullableStr(),
    payoutEligibilityReason: nullableStr(),
    suspendedReason: nullableStr(), closedReason: nullableStr(),
  },
);
const profilePublic = obj(
  [...Object.keys(profileProps), "followerCount", "publishedCount", "activeTierCount"],
  {
    ...profileProps,
    followerCount: int({ minimum: 0 }),
    publishedCount: int({ minimum: 0 }),
    activeTierCount: int({ minimum: 0 }),
  },
);
const tierView = obj(
  ["id", "profileId", "name", "description", "priceMinor", "currency",
   "interval", "benefits", "status", "version", "createdAt", "updatedAt"],
  {
    id: str(), profileId: str(), name: str(), description: nullableStr(),
    priceMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    interval: { type: "string", enum: ["monthly", "yearly"] },
    benefits: { type: "array", items: str(), maxItems: 20 },
    status: { type: "string", enum: ["draft", "active", "paused", "archived"] },
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const contentProps = {
  id: str(), profileId: str(),
  kind: { type: "string", enum: contentKinds },
  title: str(), summary: nullableStr(),
  category: { type: "string", enum: creatorCategories },
  languages: { type: "array", items: str(), maxItems: 10 },
  tags: { type: "array", items: str(), maxItems: 15 },
  access: { type: "string", enum: ["free", "paid", "members"] },
  priceMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
  currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  tierId: nullableStr(),
  deliveryMode: { type: "string", const: "digital" },
  status: {
    type: "string",
    enum: ["draft", "pending_review", "published", "scheduled",
           "unpublished", "rejected", "archived", "taken_down"],
  },
  reviewStatus: {
    type: "string",
    enum: ["not_submitted", "pending", "approved", "rejected"],
  },
  publishAt: nullableDateTime(), publishedAt: nullableDateTime(),
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const contentOwn = obj(
  [...Object.keys(contentProps), "bodyRef", "bodyText", "reviewReason",
   "reviewedBy", "rejectedAtVersion", "takedownReason", "takedownAppeal"],
  {
    ...contentProps,
    bodyRef: nullableStr(), bodyText: nullableStr(),
    reviewReason: nullableStr(), reviewedBy: nullableStr(),
    rejectedAtVersion: { type: ["integer", "null"], minimum: 1 },
    takedownReason: nullableStr(),
    takedownAppeal: {
      type: ["object", "null"],
      required: ["note", "at", "status"],
      properties: {
        note: str(), at: dateTime(),
        status: { type: "string", enum: ["pending", "restored", "upheld"] },
      },
      additionalProperties: false,
    },
  },
);
const contentView = obj(
  [...Object.keys(contentProps), "locked"],
  {
    ...contentProps,
    locked: bool({
      description:
        "True for paid/members content without a host-verified " +
        "entitlement: bodyRef/bodyText are then ABSENT (not null). " +
        "The wired app injects no entitlement lookup, so non-owners " +
        "always see paid/members bodies locked today.",
    }),
    bodyRef: nullableStr({
      description: "Present only when unlocked (owner/ops, free content, or verified entitlement).",
    }),
    bodyText: nullableStr({
      description: "Present only when unlocked (owner/ops, free content, or verified entitlement).",
    }),
    reviewReason: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    reviewedBy: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    rejectedAtVersion: { type: ["integer", "null"], minimum: 1 },
    takedownReason: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    takedownAppeal: {
      description: "Owner/ops view only; deleted for everyone else.",
    },
  },
);
const payoutView = obj(
  ["id", "profileId", "methodId", "amountMinor", "currency",
   "idempotencyKey", "status", "allocations", "debitCoverMinor",
   "approvedBy", "rejectedReason", "cancelledBy", "providerRef",
   "processingStartedAt", "confirmationRef", "paidAt", "failureReason",
   "providerFailureRef", "version", "createdAt", "updatedAt"],
  {
    id: str(), profileId: str(), methodId: str(),
    amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    idempotencyKey: str(),
    status: {
      type: "string",
      enum: ["requested", "approved", "processing", "paid", "failed",
             "rejected", "cancelled"],
      description:
        "A fresh request is \"requested\" — no money has moved. \"paid\" " +
        "is reachable only after ops approval, provider processing and " +
        "an exact-amount provider confirmation recorded by ops.",
    },
    allocations: {
      type: "array", minItems: 1,
      items: obj(["earningId", "amountMinor", "status"], {
        earningId: str(),
        amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
        status: { type: "string", enum: ["reserved", "released", "settled"] },
        paidOutMinor: int({ minimum: 0 }),
      }),
    },
    debitCoverMinor: int({ minimum: 0 }),
    approvedBy: nullableStr(), rejectedReason: nullableStr(),
    cancelledBy: nullableStr(), providerRef: nullableStr(),
    processingStartedAt: nullableDateTime(),
    confirmationRef: nullableStr(), paidAt: nullableDateTime(),
    failureReason: nullableStr(), providerFailureRef: nullableStr(),
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
    replayed: {
      type: "boolean", const: true,
      description: "Present only when the idempotency key replayed the original payout (still 201).",
    },
  },
);

export const CREATOR_OVERRIDES = Object.freeze({
  // ---- creator (Wave 26) ---------------------------------------------------
  "GET /api/v1/creator/creators": {
    summary: "Public creator discovery (active profiles only)",
    parameters: [
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the category allowlist; unknown is 400 INVALID_CATEGORY. An empty value is ignored."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match; empty is ignored."),
      queryParam("q", { type: "string" },
        "Lowercased substring over displayName/handle/bio; empty is ignored (no length cap)."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); a non-numeric value falls back to the default, but 0 or > 200 is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("A page of active creators by handle; payout/KYC internals and ownerId are stripped.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: { type: "array", items: profilePublic },
      })),
      "400": err("400 VALIDATION (paging) or INVALID_CATEGORY."),
    },
  },

  "GET /api/v1/creator/creators/:id": {
    summary: "Get a creator profile by id or handle (public view)",
    responses: {
      "200": ok("The public profile with follower/published/active-tier counts; ownerId and payout/KYC/suspension fields are stripped. Suspended/closed profiles remain visible here; drafts do not.", profilePublic),
      "404": err("404 NOT_FOUND — unknown id/handle, or the profile is still a draft."),
    },
  },

  "GET /api/v1/creator/creators/:id/tiers": {
    summary: "A creator's active membership tiers (public)",
    responses: {
      "200": ok("Active tiers only, oldest first; draft/paused/archived tiers are not listed. Prices are the tier's asking price — no membership is sold by this read.", obj(["tiers"], {
        tiers: { type: "array", items: tierView },
      })),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
    },
  },

  "POST /api/v1/creator/profiles": {
    summary: "Create the caller's creator profile (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["handle", "displayName"],
      properties: {
        handle: str({
          maxLength: 30,
          description: "Trimmed and lowercased; then 3-30 chars of a-z 0-9 _ - starting alphanumeric, not reserved (admin, ops, creator, ...).",
        }),
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        bio: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars. Guaranteed-income copy is 400 MISLEADING_CLAIM.",
        },
        categories: {
          type: ["array", "null"], maxItems: 5,
          items: { type: "string", enum: creatorCategories },
          description: "Absent or null means []; entries trimmed/lowercased against the allowlist and de-duplicated.",
        },
        languages: languageListField,
        ...creatorPhysical,
      },
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. One non-closed profile per account."),
    responses: {
      "201": ok("The draft profile in the owner's full view (payoutEligibility starts not_verified).", profileOwn),
      "400": err("400 VALIDATION (handle/name bound), INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "409": err("409 PROFILE_EXISTS (caller already has a non-closed profile) or HANDLE_TAKEN."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "PATCH /api/v1/creator/profiles/:id": {
    summary: "Edit own creator profile (handle is permanent)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        bio: {
          type: ["string", "null"], maxLength: 1000,
          description: "Null clears the bio; otherwise trimmed non-empty <= 1000 chars.",
        },
        categories: {
          type: ["array", "null"], maxItems: 5,
          items: { type: "string", enum: creatorCategories },
          description: "Null clears to []; otherwise trimmed/lowercased and de-duplicated.",
        },
        languages: languageListField,
        handle: {
          description: "Forwarded precisely to be refused: sending handle at all (even null or the same value) is 400 VALIDATION — handles never change or recycle.",
        },
        ...creatorPhysical,
      },
    }, "Partial update: absent fields keep their values."),
    responses: {
      "200": ok("The updated profile in the owner's full view.", profileOwn),
      "400": err("400 VALIDATION (including any handle field), INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can edit it."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — a closed or suspended profile cannot be edited."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/creator/profiles/:id/tiers": {
    summary: "Create a membership tier (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "interval", "priceMinor", "currency"],
      properties: {
        name: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        description: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        interval: {
          type: "string", enum: ["monthly", "yearly"],
          description: "Exact value only — not lowercased, \"Monthly\" is 400 VALIDATION.",
        },
        benefits: {
          type: "array", maxItems: 20,
          items: str({ minLength: 1, maxLength: 200 }),
          description: "Absent means []; null is refused. Each benefit trimmed non-empty <= 200 chars.",
        },
        priceMinor: minorField("Safe integer minor units >= 1 per interval; floats refused. This records the asking price — no membership payment is taken here."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED server-side."),
        ...creatorPhysical,
      },
    }),
    responses: {
      "201": ok("The draft tier (not yet sellable; activation also needs an active profile).", tierView),
      "400": err("400 VALIDATION, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can create tiers."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — a closed or suspended profile cannot create tiers."),
      "503": err("503 MODULE_DISABLED — memberships kill switch is off."),
    },
  },

  "PATCH /api/v1/creator/tiers/:id": {
    summary: "Edit a draft/paused tier (interval/benefits are not read)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        description: {
          type: ["string", "null"], maxLength: 1000,
          description: "Null clears the description; otherwise trimmed non-empty <= 1000 chars.",
        },
        priceMinor: minorField("Safe integer minor units >= 1; null is refused. Applies to new members only."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED; null is refused."),
      },
    }, "Only name/description/priceMinor/currency are read; interval, " +
       "benefits and physical fields are ignored, not rejected."),
    responses: {
      "200": ok("The updated tier.", tierView),
      "400": err("400 VALIDATION or MISLEADING_CLAIM."),
      "403": err("403 FORBIDDEN — only the owning creator can edit the tier."),
      "404": err("404 NOT_FOUND — unknown tier id."),
      "409": err("409 INVALID_STATE — pause the tier before editing; active/archived tiers are frozen."),
      "503": err("503 MODULE_DISABLED — memberships kill switch is off."),
    },
  },

  "POST /api/v1/creator/profiles/:id/contents": {
    summary: "Create content (draft; paid/members access recorded, not sold)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "kind", "category"],
      properties: {
        title: str({ minLength: 3, maxLength: 160, description: "Trimmed, 3-160 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        summary: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        bodyRef: {
          description: "Https URL without embedded credentials, normalised. A falsy value (absent, null, \"\", false, 0) is ignored as absent.",
        },
        bodyText: {
          type: ["string", "null"], maxLength: 200000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 200000 chars. At least one of bodyRef/bodyText is required.",
        },
        kind: {
          type: "string", enum: contentKinds,
          description: "Trimmed and lowercased; only digital kinds exist, anything else is 400 INVALID_KIND.",
        },
        category: {
          type: "string", enum: creatorCategories,
          description: "Trimmed and lowercased; unknown is 400 INVALID_CATEGORY.",
        },
        languages: languageListField,
        tags: slugListField(15,
          "Absent or null means []; trimmed, lowercased, spaces " +
          "become hyphens, de-duplicated, at most 15."),
        access: {
          type: ["string", "null"], enum: ["free", "paid", "members", null],
          description: "Absent or null defaults to \"free\"; exact value otherwise (not lowercased).",
        },
        priceMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Required >= 1 when access is paid; for free/members it is ignored and stored as null, even if sent.",
        },
        currency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "Required with paid access (trimmed, UPPERCASED); ignored and stored null for free/members.",
        },
        tierId: {
          type: ["string", "null"], maxLength: 200,
          description: "Required for members access and must be the creator's own non-archived tier; ignored and stored null otherwise.",
        },
        publishAt: isoCoercedField(
          "Absent or null means publish immediately once approved; " +
          "otherwise new Date()-coerced and normalised to ISO " +
          "(scheduling happens at publish time)."),
        ...creatorPhysical,
      },
    }, "Only the named fields are read; entitlement/paid claims in " +
       "the body are ignored."),
    responses: {
      "201": ok("The draft content in the owner's full view, body included. Paid/members pricing is recorded only — nothing is sold or unlocked by creating it.", contentOwn),
      "400": err("400 VALIDATION (bound, missing body, paid price/currency, members tier), INVALID_KIND, INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can create content."),
      "404": err("404 NOT_FOUND — unknown profile, or a members tierId that does not exist."),
      "409": err("409 INVALID_STATE — closed/suspended profile, or members content referencing an archived tier."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "GET /api/v1/creator/contents": {
    summary: "Public content discovery (published, active creators)",
    parameters: [
      queryParam("profileId", { type: "string" },
        "Profile id or handle filter; an unknown value is 404 NOT_FOUND once a published row is compared (an empty catalog answers 200)."),
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the allowlist; unknown is 400 INVALID_CATEGORY. Empty is ignored."),
      queryParam("kind", { type: "string" },
        "Trimmed and lowercased against the digital kinds; unknown is 400 INVALID_KIND. Empty is ignored."),
      queryParam("access", { type: "string", enum: ["free", "paid", "members"] },
        "Exact value only; anything else is 400 VALIDATION. Empty is ignored."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match; empty is ignored."),
      queryParam("q", { type: "string" },
        "Lowercased substring over title/summary/tags; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to the default, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("A page of published content, newest first. Paid/members items are locked with bodyRef/bodyText absent; free items carry their body.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: { type: "array", items: contentView },
      })),
      "400": err("400 VALIDATION (access/paging), INVALID_CATEGORY or INVALID_KIND."),
      "404": err("404 NOT_FOUND — profileId names no creator (when rows exist to compare)."),
    },
  },

  "GET /api/v1/creator/contents/:id": {
    summary: "Get one published content (public view)",
    responses: {
      "200": ok("The published content; paid/members bodies are locked and absent for anonymous callers, free bodies are included. Review/takedown internals are stripped.", contentView),
      "404": err("404 NOT_FOUND — unknown id, or the content is not published."),
    },
  },

  "GET /api/v1/creator/contents/:id/access": {
    summary: "Get content with the caller's entitlement applied",
    responses: {
      "200": ok("The content unlocked only for the owner, moderation ops, free access, or a host-verified entitlement/membership. The wired app injects no entitlement lookup, so paid/members content stays locked for every non-owner today — a client-supplied paid/entitlement claim is never read.", contentView),
      "404": err("404 NOT_FOUND — unknown id, or unpublished content the caller does not own."),
    },
  },

  "POST /api/v1/creator/profiles/:id/follow": {
    summary: "Follow a creator (idempotent)",
    requestBody: noBody(),
    responses: {
      "200": ok("Following state and the counted follower total; repeating the call changes nothing.", obj(
        ["profileId", "following", "followerCount"],
        {
          profileId: str(),
          following: { type: "boolean", const: true },
          followerCount: int({ minimum: 0 }),
        },
      )),
      "400": err("400 VALIDATION — a creator cannot follow themselves."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — only an active creator can be followed."),
      "503": err("503 MODULE_DISABLED — follows kill switch is off."),
    },
  },

  "POST /api/v1/creator/profiles/:id/payouts": {
    summary: "Request a payout of available earnings (reserves, does not pay)",
    parameters: [
      {
        name: "Idempotency-Key", in: "header", required: false,
        description: "Alternative to the body's idempotencyKey; the body string wins when both are sent. One of the two is required.",
        schema: { type: "string", minLength: 8, maxLength: 200 },
      },
    ],
    requestBody: jsonBody({
      type: "object",
      required: ["methodId", "amountMinor", "currency"],
      properties: {
        methodId: str({
          description: "The caller's own verified payout method id; an unknown or foreign id is 404 NOT_FOUND.",
        }),
        amountMinor: minorField(
          "Safe integer minor units >= 1, at least the configured " +
          "minimum (default 1000) and at most the available balance " +
          "in this currency; floats refused."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED server-side."),
        idempotencyKey: str({
          minLength: 8, maxLength: 200,
          description: "8-200 chars after trimming (or the Idempotency-Key header). Same key + same method/amount/currency replays the original payout with replayed: true, still 201; same key + different details is 409 CONFLICT.",
        }),
        ...creatorSecretProps,
      },
    }, "The payout is created as \"requested\" with earnings " +
       "reserved — no money moves until ops approve, a provider " +
       "processes it, and ops record the provider's exact-amount " +
       "confirmation."),
    responses: {
      "201": ok("The requested payout (or its idempotent replay) with FIFO earning allocations reserved.", payoutView),
      "400": err("400 VALIDATION (key/amount/currency bound) or RAW_SECRET_REJECTED."),
      "403": err("403 FORBIDDEN — only the profile owner can request its payouts."),
      "404": err("404 NOT_FOUND — unknown profile, or methodId is not the caller's method."),
      "409": err("409 CONFLICT — idempotencyKey reused with different payout details."),
      "422": err("422 PAYOUT_NOT_ELIGIBLE (KYC not verified), METHOD_NOT_VERIFIED, BELOW_MINIMUM, or INSUFFICIENT_AVAILABLE (hold/shortfall detail in the message)."),
      "503": err("503 MODULE_DISABLED — payouts kill switch is off."),
    },
  },

});
