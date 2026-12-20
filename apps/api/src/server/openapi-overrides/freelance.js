/**
 * freelance core-route OpenAPI schema overrides (12 operations).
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
  slugListField,
  str,
  upperCurrencyField,
} from "./helpers.js";


// ---- freelance ------------------------------------------------------------

const gigCategories = [
  "software-development", "web-design", "mobile-app-development",
  "graphic-design", "logo-and-branding", "ui-ux-design",
  "writing-and-translation", "copywriting", "digital-marketing",
  "seo-and-content-strategy", "social-media-management",
  "video-and-animation", "audio-and-music", "voice-over-remote",
  "data-and-ai", "data-entry-and-research", "cybersecurity-remote",
  "ecommerce-setup", "online-tutoring", "course-creation",
  "business-consulting-remote", "virtual-assistance",
  "accounting-and-finance-remote", "legal-documents-remote",
];
const freelancePhysical = {
  ...digitalOnlyProps([
    "shippingAddress", "deliveryAddress", "postalAddress", "address",
    "location", "onSite", "inPerson", "physicalDelivery", "shipping",
    "meetInPerson", "siteVisit", "travelRequired",
  ]),
  deliveryMode: deliveryModeField,
};
const gigProps = {
  id: str(), kind: { type: "string", enum: ["service", "request"] },
  title: str(), description: str(),
  category: { type: "string", enum: gigCategories },
  skills: { type: "array", items: str(), minItems: 1, maxItems: 15 },
  languages: { type: "array", items: str(), maxItems: 10 },
  deliveryMode: { type: "string", const: "digital" },
  amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
  currency: str({ pattern: "^[A-Z]{3}$" }),
  deliveryDays: int({ minimum: 1, maximum: 365 }),
  revisionsIncluded: {
    type: ["integer", "null"], minimum: 0, maximum: 20,
    description: "Null only after a PATCH that sent revisionsIncluded: null (stored as sent).",
  },
  expiresAt: nullableDateTime(),
  status: {
    type: "string",
    enum: ["draft", "published", "paused", "filled", "closed", "expired", "archived"],
  },
  publishedAt: nullableDateTime(),
  createdAt: dateTime(), updatedAt: dateTime(),
  proposalCount: int({ minimum: 0 }),
  submittedProposalCount: int({ minimum: 0 }),
};
const gigOwn = obj(
  [...Object.keys(gigProps), "ownerId", "closedReason"],
  { ...gigProps, ownerId: str(), closedReason: nullableStr() },
);
const gigPublic = obj(Object.keys(gigProps), {
  ...gigProps,
  status: { type: "string", const: "published" },
});
const gigFields = {
  kind: {
    type: "string", enum: ["service", "request"],
    description:
      "Trimmed and lowercased server-side (\" SERVICE \" is accepted); " +
      "service = freelancer's starting price, request = client's budget cap.",
  },
  title: str({ minLength: 5, maxLength: 120, description: "Trimmed, 5-120 chars." }),
  description: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
  category: {
    type: "string", enum: gigCategories,
    description: "Trimmed and lowercased; only digital-service categories exist, anything else is 400 INVALID_CATEGORY.",
  },
  skills: slugListField(15,
    "At least one skill after normalisation (trimmed, lowercased, " +
    "spaces become hyphens, de-duplicated, at most 15); absent, null " +
    "or [] is 400 VALIDATION."),
  languages: languageListField,
  amountMinor: minorField(
    "Safe integer minor units >= 1 (starting price for a service, " +
    "budget cap for a request); floats are refused, never rounded."),
  currency: upperCurrencyField(
    "3-letter code, trimmed and UPPERCASED server-side (\"bdt\" is " +
    "accepted and stored as \"BDT\"); non-letters are 400 VALIDATION."),
  deliveryDays: int({ minimum: 1, maximum: 365, description: "Integer 1-365; null is refused." }),
  revisionsIncluded: {
    type: ["integer", "null"], minimum: 0, maximum: 20,
    description: "Absent or null defaults to 2 on create; on PATCH, null is stored as null.",
  },
  expiresAt: isoCoercedField(
    "Absent or null means no expiry; otherwise parsed with new Date() " +
    "(any value Date accepts, incl. a JSON number, is coerced) and " +
    "normalised to ISO. Must be in the future; unparseable is 400 VALIDATION."),
  ...freelancePhysical,
};
const milestonePlanItem = obj(["seq", "title", "amountMinor", "dueInDays"], {
  seq: int({ minimum: 1, maximum: 20 }),
  title: str(), amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
  dueInDays: { type: ["integer", "null"], minimum: 1, maximum: 365 },
});
const proposalView = obj(
  ["id", "gigId", "proposerId", "coverLetter", "amountMinor", "currency",
   "deliveryDays", "revisionsIncluded", "milestonePlan", "status",
   "rejectionReason", "contractId", "expiresAt", "createdAt", "updatedAt"],
  {
    id: str(), gigId: str(), proposerId: str(), coverLetter: str(),
    amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    deliveryDays: int({ minimum: 1, maximum: 365 }),
    revisionsIncluded: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    milestonePlan: { type: "array", items: milestonePlanItem, minItems: 1, maxItems: 20 },
    status: {
      type: "string",
      enum: ["submitted", "accepted", "rejected", "withdrawn", "expired"],
    },
    rejectionReason: nullableStr(), contractId: nullableStr(),
    expiresAt: dateTime(), createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const contractView = obj(
  ["id", "gigId", "proposalId", "clientId", "freelancerId", "title",
   "category", "totalMinor", "currency", "deliveryDays",
   "revisionsIncluded", "platformFeeBps", "status", "outcome",
   "cancelRequestedBy", "cancelReason", "startedAt", "completedAt",
   "cancelledAt", "createdAt", "updatedAt", "milestoneCount",
   "fundedMinor", "releasedGrossMinor", "refundedMinor"],
  {
    id: str(), gigId: str(), proposalId: str(), clientId: str(),
    freelancerId: str(), title: str(),
    category: { type: "string", enum: gigCategories },
    totalMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    deliveryDays: int({ minimum: 1, maximum: 365 }),
    revisionsIncluded: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    platformFeeBps: int({ minimum: 0, maximum: 5000 }),
    status: { type: "string", enum: ["active", "disputed", "completed", "cancelled"] },
    outcome: {
      type: ["string", "null"],
      enum: ["completed", "completed_with_refund", "completed_all_refunded",
             "cancelled_by_mutual_agreement", null],
    },
    cancelRequestedBy: nullableStr(), cancelReason: nullableStr(),
    startedAt: dateTime(), completedAt: nullableDateTime(),
    cancelledAt: nullableDateTime(),
    createdAt: dateTime(), updatedAt: dateTime(),
    milestoneCount: int({ minimum: 1 }),
    fundedMinor: int({
      minimum: 0,
      description: "Sum of milestones carrying an escrowRef — recorded references, not money this module holds.",
    }),
    releasedGrossMinor: int({ minimum: 0 }),
    refundedMinor: int({ minimum: 0 }),
  },
);
const milestoneView = obj(
  ["id", "contractId", "seq", "title", "amountMinor", "currency",
   "dueInDays", "status", "escrowRef", "fundedAt", "startedAt",
   "deliverableNote", "deliverableUrl", "deliverableFileRef",
   "submittedAt", "submissionCount", "revisionCount", "revisionReason",
   "approvedAt", "autoApproved", "releasedGrossMinor", "refundedMinor",
   "createdAt", "updatedAt"],
  {
    id: str(), contractId: str(), seq: int({ minimum: 1 }),
    title: str(), amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    dueInDays: { type: ["integer", "null"], minimum: 1, maximum: 365 },
    status: {
      type: "string",
      enum: ["pending_funding", "funded", "in_progress", "submitted",
             "revision_requested", "approved", "disputed",
             "resolved_released", "resolved_refunded", "resolved_split",
             "cancelled"],
    },
    escrowRef: nullableStr({
      description: "External escrow reference recorded after host verification; null until funded. This module never collects or holds the money.",
    }),
    fundedAt: nullableDateTime(), startedAt: nullableDateTime(),
    deliverableNote: nullableStr(), deliverableUrl: nullableStr(),
    deliverableFileRef: nullableStr(),
    submittedAt: nullableDateTime(),
    submissionCount: int({ minimum: 0 }), revisionCount: int({ minimum: 0 }),
    revisionReason: nullableStr(), approvedAt: nullableDateTime(),
    autoApproved: bool(),
    releasedGrossMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

export const FREELANCE_OVERRIDES = Object.freeze({
  // ---- freelance (Wave 26) -------------------------------------------------
  "GET /api/v1/freelance/gigs": {
    summary: "Public gig discovery (published, unexpired, owner redacted)",
    parameters: [
      queryParam("kind", { type: "string", enum: ["service", "request"] },
        "Exact value only (not lowercased here); anything else is 400 VALIDATION."),
      queryParam("category", { type: "string" },
        "Trimmed and lowercased, then checked against the digital-category allowlist; unknown is 400 INVALID_CATEGORY."),
      queryParam("skill", { type: "string" },
        "Lowercased exact skill match (spaces are not hyphenated here)."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match."),
      queryParam("currency", { type: "string" },
        "Trimmed and uppercased 3-letter code; malformed is 400 VALIDATION."),
      queryParam("maxAmountMinor", { type: "string" },
        "Read with Number() and truncated; a non-numeric value is ignored (no cap). A cap <= 0 is 400 VALIDATION once a published gig is actually compared."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased title/description substring, <= 120 chars; an empty q is 400 VALIDATION, not ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); a non-numeric value falls back to 50, but 0 or > 200 is 400 VALIDATION, never clamped."),
    ],
    responses: {
      "200": ok("Published, unexpired gigs newest-published first; ownerId and closedReason are stripped.", obj(["gigs"], {
        gigs: { type: "array", items: gigPublic },
      })),
      "400": err("400 VALIDATION (kind/limit/q/maxAmountMinor) or INVALID_CATEGORY."),
    },
  },

  "POST /api/v1/freelance/gigs": {
    summary: "Create a gig (draft; owner forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["kind", "title", "description", "category", "skills",
                 "amountMinor", "currency", "deliveryDays"],
      properties: gigFields,
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. The gig starts as a draft — nothing is listed or " +
       "charged by this call."),
    responses: {
      "201": ok("The draft gig in the owner's view.", gigOwn),
      "400": err("400 VALIDATION (field bound, empty skills, past expiresAt), INVALID_CATEGORY or DIGITAL_ONLY (physical/on-site field)."),
      "422": err("422 LIMIT_EXCEEDED — owner already has the maximum active gigs (default 50)."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },

  "GET /api/v1/freelance/gigs/:id": {
    summary: "Get one published gig (public view)",
    responses: {
      "200": ok("The published, unexpired gig; ownerId and closedReason are stripped.", gigPublic),
      "404": err("404 NOT_FOUND — unknown id, or the gig is not published / has expired (indistinguishable)."),
    },
  },

  "PATCH /api/v1/freelance/gigs/:id": {
    summary: "Edit own gig (draft or paused only)",
    requestBody: jsonBody({
      type: "object",
      properties: Object.fromEntries(
        Object.entries(gigFields).filter(([k]) => k !== "kind")),
    }, "Partial update: absent fields keep their values, kind is not " +
       "read at all. Null is not a default here — title/description/" +
       "amountMinor/currency/deliveryDays null is refused, skills " +
       "null becomes [] and is then refused, languages null clears " +
       "to [], expiresAt null clears the expiry, and " +
       "revisionsIncluded null is stored as null."),
    responses: {
      "200": ok("The updated gig in the owner's view.", gigOwn),
      "400": err("400 VALIDATION, INVALID_CATEGORY or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the gig owner can edit it."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 INVALID_STATE — gig is not draft/paused (pause it first), or currency change while submitted proposals exist."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },

  "POST /api/v1/freelance/gigs/:id/publish": {
    summary: "Publish own gig (draft/paused -> published)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published gig in the owner's view.", gigOwn),
      "403": err("403 FORBIDDEN — only the gig owner can publish it."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 INVALID_STATE — gig is not draft/paused, or it has expired (extend expiresAt first)."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },

  "GET /api/v1/freelance/gigs/:id/proposals": {
    summary: "Proposals on a gig (owner sees all, others only their own)",
    responses: {
      "200": ok("Proposals oldest first; a non-owner silently sees only their own, never other proposers'.", obj(["proposals"], {
        proposals: { type: "array", items: proposalView },
      })),
      "404": err("404 NOT_FOUND — unknown gig id."),
    },
  },

  "POST /api/v1/freelance/gigs/:id/proposals": {
    summary: "Submit a proposal with a milestone plan",
    requestBody: jsonBody({
      type: "object",
      required: ["coverLetter", "amountMinor", "deliveryDays", "milestonePlan"],
      properties: {
        coverLetter: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
        amountMinor: minorField(
          "Safe integer minor units >= 1; for a request gig it must " +
          "not exceed the budget, for a service gig not undercut the " +
          "starting price (400 VALIDATION)."),
        currency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "Absent or null defaults to the gig currency; otherwise trimmed/uppercased and must equal it.",
        },
        deliveryDays: int({ minimum: 1, maximum: 365, description: "Integer 1-365; null is refused." }),
        revisionsIncluded: {
          type: ["integer", "null"], minimum: 0, maximum: 20,
          description: "Absent or null defaults to the gig's revisionsIncluded.",
        },
        milestonePlan: {
          type: "array", minItems: 1, maxItems: 20,
          items: {
            type: "object", required: ["title", "amountMinor"],
            properties: {
              title: str({ minLength: 3, maxLength: 120, description: "Trimmed, 3-120 chars." }),
              amountMinor: minorField("Safe integer minor units >= 1."),
              dueInDays: {
                type: ["integer", "null"], minimum: 1, maximum: 365,
                description: "Absent or null means no due offset.",
              },
            },
          },
          description:
            "1-20 milestones (default cap) whose amounts must sum " +
            "EXACTLY to amountMinor, else 400 VALIDATION.",
        },
        expiresAt: isoCoercedField(
          "Absent or null defaults to 30 days out (host-configurable " +
          "TTL); otherwise new Date()-coerced, must be future, and is " +
          "clamped down to the gig's own expiry when that is sooner."),
        ...freelancePhysical,
      },
    }, "Only the named fields are read; proposer-naming fields are ignored."),
    responses: {
      "201": ok("The submitted proposal; no contract or escrow exists yet.", proposalView),
      "400": err("400 VALIDATION (bound, amount vs gig price/budget, plan sum) or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — proposing on your own gig."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 DUPLICATE (already a submitted proposal on this gig) or INVALID_STATE (gig not published/expired)."),
      "422": err("422 LIMIT_EXCEEDED — gig already has the maximum submitted proposals (default 200)."),
      "503": err("503 MODULE_DISABLED — proposals kill switch is off."),
    },
  },

  "POST /api/v1/freelance/proposals/:id/accept": {
    summary: "Accept a proposal: creates the contract and its milestones",
    requestBody: noBody(),
    responses: {
      "201": ok("The accepted proposal, the active contract, and its pending_funding milestones. Accepting a request gig fills it and rejects other submitted proposals; a service gig stays published. No money is collected — milestones are unfunded until escrow is host-verified.", obj(
        ["proposal", "contract", "milestones"],
        {
          proposal: proposalView, contract: contractView,
          milestones: { type: "array", items: milestoneView, minItems: 1 },
        },
      )),
      "403": err("403 FORBIDDEN — only the gig owner can accept."),
      "404": err("404 NOT_FOUND — unknown proposal id."),
      "409": err("409 INVALID_STATE — proposal not submitted/expired, or gig not published."),
      "503": err("503 MODULE_DISABLED — contracts kill switch is off."),
    },
  },

  "GET /api/v1/freelance/contracts/:id": {
    summary: "Get a contract (parties or moderation ops)",
    responses: {
      "200": ok("The contract with counted milestone/funded/released/refunded totals.", contractView),
      "403": err("403 FORBIDDEN — only the two contract parties (or platform.content.moderate ops) can view it."),
      "404": err("404 NOT_FOUND — unknown contract id."),
    },
  },

  "POST /api/v1/freelance/milestones/:id/fund": {
    summary: "Fund a milestone's escrow (host-verified reference only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        escrowRef: str({
          minLength: 3, maxLength: 200,
          description: "The parent payment system's escrow reference, trimmed 3-200 chars; validated only after host verification succeeds. Reusing a reference recorded on another milestone is 409 DUPLICATE.",
        }),
        amountMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Absent or null defaults to the milestone amount; otherwise must equal it exactly (400 VALIDATION).",
        },
      },
    }, "Funding never trusts a client claim: the host-injected " +
       "verifyEscrow must return true for this reference/amount. The " +
       "wired app injects no verifier, so today every fund call that " +
       "passes the party gate answers 503 and the milestone stays " +
       "pending_funding — no escrow is held on this module's word."),
    responses: {
      "200": ok("The funded milestone with its recorded escrowRef (the money itself is held by the parent payment system, not here).", milestoneView),
      "400": err("400 VALIDATION — amountMinor not equal to the milestone amount, or a malformed escrowRef (after verification)."),
      "403": err("403 FORBIDDEN — a stranger to the contract (checked first), or the freelancer: only the client funds."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 DUPLICATE (escrowRef already recorded) or INVALID_STATE (contract not active, milestone not pending_funding, or an earlier milestone is unfinished)."),
      "422": err("422 ESCROW_NOT_VERIFIED — the host verifier did not confirm this escrow reference."),
      "503": err("503 ESCROW_VERIFIER_NOT_CONFIGURED (no verifier wired — the current wired default; milestone stays pending_funding) or MODULE_DISABLED."),
    },
  },

  "POST /api/v1/freelance/milestones/:id/submit": {
    summary: "Submit a milestone deliverable (freelancer)",
    requestBody: jsonBody({
      type: "object",
      required: ["deliverableNote"],
      properties: {
        deliverableNote: str({ minLength: 10, maxLength: 5000, description: "Trimmed, 10-5000 chars." }),
        deliverableUrl: {
          description:
            "Https URL without embedded credentials, normalised. A " +
            "falsy value (absent, null, \"\", false, 0) is ignored as " +
            "absent; a truthy non-string is 400 VALIDATION.",
        },
        deliverableFileRef: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; otherwise trimmed non-empty <= 500 chars (an empty string is refused). At least one of deliverableUrl/deliverableFileRef is required.",
        },
        ...freelancePhysical,
      },
    }),
    responses: {
      "200": ok("The submitted milestone awaiting client review.", milestoneView),
      "400": err("400 VALIDATION (note bound, missing deliverable, non-https url) or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the contract's freelancer can submit."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 INVALID_STATE — contract not active, or milestone not in_progress/revision_requested."),
      "503": err("503 MODULE_DISABLED — milestones kill switch is off."),
    },
  },

  "POST /api/v1/freelance/milestones/:id/approve": {
    summary: "Approve a submitted milestone (client; release is a ledger instruction)",
    requestBody: noBody(),
    responses: {
      "200": ok("The approved milestone, the contract, and the release split. The release is recorded as ledger instructions (freelancer net + platform fee, status \"recorded\") for the parent app to execute — this call does not itself pay anyone.", obj(
        ["milestone", "contract", "release"],
        {
          milestone: milestoneView, contract: contractView,
          release: obj(["grossMinor", "feeMinor", "netMinor"], {
            grossMinor: int({ minimum: 1, maximum: MAX_SAFE }),
            feeMinor: int({ minimum: 0, maximum: MAX_SAFE }),
            netMinor: int({ minimum: 0, maximum: MAX_SAFE }),
          }),
        },
      )),
      "403": err("403 FORBIDDEN — only the contract's client can approve."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 INVALID_STATE — milestone is not submitted."),
      "503": err("503 MODULE_DISABLED — milestones kill switch is off."),
    },
  },

});
