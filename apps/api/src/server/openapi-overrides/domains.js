/**
 * domains core-route OpenAPI schema overrides (23 operations,
 * Wave 29). Read from server/infra-wiring.js (picks, status map)
 * and modules/domains service.js / slug.js / domain.js /
 * reserved.js / kill-switch.js.
 *
 * Honest defaults of the wired app: no DNS resolver and no SSL
 * provider are injected, so verify answers 200 with outcome
 * "dns_resolver_not_configured" and the domain stays pending_dns
 * (never verified on trust), and ssl stays pending with
 * sslReason "ssl_provider_not_configured". Verified + SSL-active
 * is still not servable until routing is confirmed with recorded
 * evidence. Released slugs/domains are tombstoned (resolve says
 * gone, reuse bans apply). Reads and release/remove are never
 * kill-switch gated. Provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, infraKillSwitchBody, int,
  jsonBody, killSwitchRecord, killSwitchSnapshot, noBody,
  nullableStr, obj, ok, queryParam, str,
} from "./helpers.js";

const DOMAINS_FLAGS = ["module", "slugClaim", "customDomain",
  "dnsVerification", "sslProvisioning", "resolution"];
const nullableDateTime = () => ({ type: ["string", "null"], format: "date-time" });
const slugField = (description) => str({
  minLength: 3, maxLength: 40,
  description: description ??
    "Trimmed + lowercased, then 3-40 chars of [a-z0-9] with single " +
    "hyphens, never starting/ending with one; anything else is " +
    "400 VALIDATION_ERROR, reserved/lookalike names 409 NAME_RESERVED.",
});

const slugView = obj(
  ["slug", "tenantId", "status", "fqdn", "claimedAt", "releasedAt",
    "reuseBanUntil"],
  {
    slug: str(),
    tenantId: nullableStr({ description: "Null only for a banned name that was never claimed." }),
    status: enumOf(["active", "released", "banned"]),
    fqdn: nullableStr({ description: "<slug>.<rootDomain>, or null when no root domain is configured." }),
    claimedAt: nullableDateTime(),
    releasedAt: nullableDateTime(),
    reuseBanUntil: nullableDateTime({
      description: "Released names cannot be claimed by another tenant until then (default 365 days); null while active or permanently banned.",
    }),
  },
);
const domainView = obj(
  ["id", "tenantId", "domain", "status", "txtRecordName",
    "txtRecordValue", "tokenExpiresAt", "verifiedAt", "lastCheckedAt",
    "lastCheckOutcome", "attempts", "sslStatus", "sslReason",
    "sslExpiresAt", "sslIssuer", "routingStatus", "servable",
    "notServableReason", "createdAt", "updatedAt", "removedAt",
    "reuseBanUntil"],
  {
    id: str(),
    tenantId: str(),
    domain: str({ description: "Normalised bare hostname (lowercased, trailing dot stripped)." }),
    status: enumOf(["pending_dns", "verified", "verification_expired",
      "verification_lost", "removed"]),
    txtRecordName: str({ description: "_main-verify.<domain>." }),
    txtRecordValue: {
      type: "null",
      description: "Always null in views: the token value is shown once at issuance (txtRecord), only its hash is stored.",
    },
    tokenExpiresAt: nullableDateTime(),
    verifiedAt: nullableDateTime(),
    lastCheckedAt: nullableDateTime(),
    lastCheckOutcome: nullableStr({
      description: "token_expired / dns_resolver_not_configured / dns_lookup_failed / txt_matched / txt_mismatch / txt_not_found, or null before any check.",
    }),
    attempts: int({ minimum: 0 }),
    sslStatus: enumOf(["not_started", "pending", "active", "failed", "expired"]),
    sslReason: nullableStr({
      description: "e.g. awaiting_dns_verification, ssl_provider_not_configured, provider_pending, certificate_expired; null when active.",
    }),
    sslExpiresAt: nullableDateTime(),
    sslIssuer: nullableStr({ maxLength: 200 }),
    routingStatus: enumOf(["not_checked", "confirmed"]),
    servable: bool({
      description: "True only when verified + SSL active + routing confirmed.",
    }),
    notServableReason: nullableStr({
      description: "The exact blocking reason (status, ssl_<status>, routing_not_confirmed), null when servable.",
    }),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    removedAt: nullableDateTime(),
    reuseBanUntil: nullableDateTime({
      description: "Verified domains leave a 30-day (default) reuse ban for other tenants; never-verified removals leave none.",
    }),
  },
);
const txtRecord = obj(["name", "type", "value"], {
  name: str(),
  type: { type: "string", const: "TXT" },
  value: str({ description: "main-verify=<token> — shown once; publish it as the TXT record to prove control." }),
});
const reasonProp = {
  description: "Required truthy value (any JSON type; recorded in the audit detail). Absent/null/empty is 400 REASON_REQUIRED.",
};
const slugTaken = err(
  "409 SLUG_TAKEN / SLUG_REUSE_BANNED / NAME_RESERVED (reserved, " +
  "confusable, lookalike, reserved-token or infra-pattern name).");
const domainNotYours = err(
  "404 DOMAIN_NOT_YOURS — unknown, removed, or another tenant's " +
  "domain (indistinguishable on purpose).");
const domainShape = err(
  "400 VALIDATION_ERROR — not a bare registrable hostname " +
  "(scheme/port/path/wildcard/underscore/IP/localhost/special-use " +
  "TLD/platform subdomain; unicode must arrive punycoded).");
const disabled = (flag) => err(
  `503 MODULE_DISABLED — domains ${flag} (or module) kill-switch off.`);

export const DOMAINS_OVERRIDES = Object.freeze({
  "GET /api/v1/domains/slug/check": {
    summary: "Check slug availability without leaking the owner",
    parameters: [
      queryParam("slug", { type: "string" },
        "Candidate slug; missing/invalid still answers 200 with status \"invalid\"."),
    ],
    responses: {
      "200": ok("Availability verdict; a bound tenant only adds \"yours\" detection.", obj(
        ["slug", "status", "reason", "reuseBanUntil"],
        {
          slug: nullableStr({ description: "Normalised candidate, or null when slug was absent/non-string." }),
          status: enumOf(["invalid", "reserved", "available", "yours", "taken", "reuse_banned"]),
          reason: nullableStr({ description: "Shape error, reserved reason (exact/confusable/lookalike/reserved_token/banned/...), or slug_reuse_ban." }),
          matched: str({ description: "Present only when reserved: the reserved name matched." }),
          reuseBanUntil: nullableDateTime(),
        })),
    },
  },
  "GET /api/v1/domains/slug/suggestions": {
    summary: "Suggest available slugs derived from a base name",
    parameters: [
      queryParam("base", { type: "string" },
        "Base name, slugified server-side; under 3 usable chars yields []."),
      queryParam("limit", { type: "string" },
        "Integer, default 5; non-integer is 400 INVALID_QUERY, <= 0 yields []."),
    ],
    responses: {
      "200": ok("Available suggestions only (each re-checked).", obj(["suggestions"], {
        suggestions: arr(str()),
      })),
      "400": err("400 INVALID_QUERY — limit is not an integer."),
    },
  },
  "GET /api/v1/domains/slug": {
    summary: "The bound tenant's active slug, if any",
    responses: {
      "200": ok("Active slug or null.", obj(["slug"], {
        slug: { oneOf: [{ type: "null" }, slugView] },
      })),
    },
  },
  "POST /api/v1/domains/slug": {
    summary: "Claim a platform subdomain slug for the bound tenant",
    requestBody: jsonBody({
      type: "object", required: ["slug"],
      properties: { slug: slugField() },
    }, "Tenant and actor come from the session; body tenantId is never read."),
    responses: {
      "201": ok("Claimed — or duplicate: true when this tenant already holds exactly this slug (still 201).", {
        ...slugView,
        required: [...slugView.required, "duplicate"],
        properties: { ...slugView.properties, duplicate: bool() },
      }),
      "400": err("400 VALIDATION_ERROR — slug shape."),
      "409": err("409 SLUG_TAKEN / SLUG_REUSE_BANNED / NAME_RESERVED / TENANT_HAS_SLUG (rename instead)."),
      "503": disabled("slugClaim"),
    },
  },
  "PATCH /api/v1/domains/slug": {
    summary: "Rename the bound tenant's slug (old name tombstoned)",
    requestBody: jsonBody({
      type: "object", required: ["newSlug"],
      properties: { newSlug: slugField() },
    }),
    responses: {
      "200": ok("Renamed (previousSlug present), or duplicate: true when newSlug is the current slug.", {
        ...slugView,
        required: [...slugView.required, "duplicate"],
        properties: {
          ...slugView.properties,
          duplicate: bool(),
          previousSlug: str({ description: "Present only on an actual rename." }),
        },
      }),
      "400": err("400 VALIDATION_ERROR — newSlug shape."),
      "404": err("404 SLUG_NOT_YOURS — tenant has no active slug to rename."),
      "409": slugTaken,
      "503": disabled("slugClaim"),
    },
  },
  "DELETE /api/v1/domains/slug": {
    summary: "Release the bound tenant's slug (never kill-switch gated)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        slug: slugField("Optional; defaults to the tenant's current slug."),
        reason: { description: "Optional; recorded in the audit detail as sent." },
      },
    }, "A tenant can always give a name up, even with the module off. The name stays reuse-banned for other tenants (default 365 days)."),
    responses: {
      "200": ok("Released tombstone view.", slugView),
      "400": err("400 VALIDATION_ERROR — slug shape."),
      "404": err("404 SLUG_NOT_YOURS — no active slug, or the named slug is not this tenant's."),
    },
  },
  "POST /api/v1/domains/slug/ban": {
    summary: "Ban a slug permanently (ops moderation)",
    requestBody: jsonBody({
      type: "object", required: ["slug", "reason"],
      properties: { slug: slugField(), reason: reasonProp },
    }),
    responses: {
      "200": ok("Banned; an active claim ends and the name is never reusable.", {
        ...slugView,
        required: [...slugView.required, "previousTenantId"],
        properties: {
          ...slugView.properties,
          previousTenantId: nullableStr(),
        },
      }),
      "400": err("400 VALIDATION_ERROR (slug shape) / REASON_REQUIRED."),
    },
  },
  "POST /api/v1/domains/slug/ban/lift": {
    summary: "Lift a slug ban (reuse ban still runs) (ops moderation)",
    requestBody: jsonBody({
      type: "object", required: ["slug", "reason"],
      properties: { slug: slugField(), reason: reasonProp },
    }),
    responses: {
      "200": ok("Ban lifted into a released tombstone with a fresh reuse ban.", slugView),
      "400": err("400 VALIDATION_ERROR (slug shape) / REASON_REQUIRED."),
      "409": err("409 SLUG_NOT_BANNED."),
    },
  },
  "GET /api/v1/domains/custom": {
    summary: "List the bound tenant's live custom domains",
    responses: {
      "200": ok("Custom domains (removed excluded; stale pending claims expire on read).", obj(["domains"], {
        domains: arr(domainView),
      })),
    },
  },
  "POST /api/v1/domains/custom": {
    summary: "Add a custom domain; returns the one-time TXT proof",
    requestBody: jsonBody({
      type: "object", required: ["domain"],
      properties: {
        domain: str({
          maxLength: 253,
          description: "Bare hostname, e.g. learn.school.edu.bd. Trimmed/lowercased; platform subdomains are claimed as slugs instead.",
        }),
      },
    }),
    responses: {
      "201": ok("Pending DNS verification; publish txtRecord, then call verify. Nothing is verified yet.", {
        ...domainView,
        required: [...domainView.required, "txtRecord"],
        properties: { ...domainView.properties, txtRecord },
      }),
      "400": domainShape,
      "409": err("409 DOMAIN_TAKEN (claimed by another tenant, owner not leaked) / DOMAIN_ALREADY_ADDED (reissue instead) / DOMAIN_REUSE_BANNED."),
      "422": err("422 DOMAIN_LIMIT — tenant already has the maximum live custom domains (default 5)."),
      "503": disabled("customDomain"),
    },
  },
  "GET /api/v1/domains/custom/:domain": {
    summary: "Read one of the bound tenant's custom domains",
    responses: {
      "200": ok("The domain view (txtRecordValue always null).", domainView),
      "400": domainShape,
      "404": domainNotYours,
    },
  },
  "DELETE /api/v1/domains/custom/:domain": {
    summary: "Remove a custom domain (never kill-switch gated)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        reason: { description: "Optional; recorded in the audit detail as sent." },
      },
    }, "Verified domains leave a reuse-ban tombstone for other tenants."),
    responses: {
      "200": ok("Removed view (ssl/routing reset).", domainView),
      "400": domainShape,
      "404": domainNotYours,
    },
  },
  "POST /api/v1/domains/custom/:domain/reissue": {
    summary: "Reissue the TXT verification token (old token dies)",
    requestBody: noBody(),
    responses: {
      "200": ok("Back to pending_dns with a fresh one-time txtRecord; attempts reset.", {
        ...domainView,
        required: [...domainView.required, "txtRecord"],
        properties: { ...domainView.properties, txtRecord },
      }),
      "400": domainShape,
      "404": domainNotYours,
      "409": err("409 DOMAIN_ALREADY_VERIFIED."),
      "503": disabled("customDomain"),
    },
  },
  "POST /api/v1/domains/custom/:domain/verify": {
    summary: "Check the DNS TXT proof (real lookup, or honest pending)",
    requestBody: noBody(),
    responses: {
      "200": ok("Check outcome. Default wiring: outcome dns_resolver_not_configured and the domain stays pending_dns — a 200, not a fake verification and not a 503.", obj(
        ["domain", "outcome", "checkedAt"],
        {
          domain: domainView,
          outcome: enumOf(["txt_matched", "txt_mismatch", "txt_not_found",
            "dns_resolver_not_configured", "dns_lookup_failed",
            "token_expired"]),
          checkedAt: dateTime(),
          detail: str({ description: "Present only on dns_lookup_failed: the resolver error code." }),
        })),
      "400": domainShape,
      "404": domainNotYours,
      "429": err("429 VERIFY_TOO_SOON — checked within the cooldown (default 30s); details.retryAfterSeconds says when."),
      "503": disabled("dnsVerification"),
    },
  },
  "POST /api/v1/domains/custom/:domain/ssl": {
    summary: "Request SSL provisioning for a verified domain",
    requestBody: noBody(),
    responses: {
      "200": ok("Domain view. Default wiring: sslStatus pending, sslReason ssl_provider_not_configured, forever until a provider is injected. A provider claiming active without future expiry + issuer is recorded failed.", domainView),
      "400": domainShape,
      "404": domainNotYours,
      "422": err("422 SSL_NOT_ELIGIBLE — domain is not verified."),
      "503": disabled("sslProvisioning"),
    },
  },
  "POST /api/v1/domains/custom/:domain/routing": {
    summary: "Confirm routing with recorded evidence (ops)",
    requestBody: jsonBody({
      type: "object", required: ["evidence"],
      properties: {
        evidence: str({
          minLength: 1,
          description: "Observed routing proof (e.g. CNAME target); trimmed and truncated to 500 chars. Blank/non-string is 400 EVIDENCE_REQUIRED.",
        }),
      },
    }),
    responses: {
      "200": ok("Routing confirmed; servable once SSL is also active.", domainView),
      "400": err("400 EVIDENCE_REQUIRED / VALIDATION_ERROR (domain shape)."),
      "404": err("404 DOMAIN_NOT_FOUND — domain is not claimed by anyone."),
      "422": err("422 ROUTING_NOT_ELIGIBLE — domain is not verified."),
    },
  },
  "DELETE /api/v1/domains/custom/:domain/routing": {
    summary: "Mark routing lost (ops)",
    requestBody: jsonBody({
      type: "object", required: ["reason"],
      properties: { reason: reasonProp },
    }),
    responses: {
      "200": ok("Routing back to not_checked; domain stops being servable.", domainView),
      "400": err("400 REASON_REQUIRED / VALIDATION_ERROR (domain shape)."),
      "404": err("404 DOMAIN_NOT_FOUND — domain is not claimed by anyone."),
    },
  },
  "GET /api/v1/domains/reserved": {
    summary: "List reserved slug names (ops)",
    responses: {
      "200": ok("Built-in plus ops-added reserved names, sorted.", obj(["names", "count"], {
        names: arr(str()),
        count: int({ minimum: 0 }),
      })),
    },
  },
  "POST /api/v1/domains/reserved": {
    summary: "Add a reserved slug name (ops)",
    requestBody: jsonBody({
      type: "object", required: ["name", "reason"],
      properties: {
        name: slugField("Shape-normalised only — reserving an already-reserved name is a no-op that still answers 201."),
        reason: reasonProp,
      },
    }),
    responses: {
      "201": ok("Reserved; existing active slugs now matching are reported as conflicts for ops review, never silently revoked.", obj(
        ["name", "conflicts"],
        { name: str(), conflicts: arr(str()) })),
      "400": err("400 VALIDATION_ERROR (name shape) / REASON_REQUIRED."),
    },
  },
  "GET /api/v1/domains/resolve": {
    summary: "Resolve an inbound host to tenant/system/gone/not-found",
    parameters: [
      queryParam("host", { type: "string" },
        "Host header value (port/trailing dot tolerated). Missing/malformed still answers 200 with kind invalid_host."),
    ],
    responses: {
      "200": ok("Resolution verdict; tenantId is exposed only for a servable tenant/custom domain, unknown hosts get no tenant data.", obj(
        ["kind", "servable", "reason"],
        {
          kind: enumOf(["disabled", "invalid_host", "platform_root",
            "system", "not_found", "tenant", "gone", "custom_domain"]),
          servable: bool(),
          reason: nullableStr({
            description: "module_disabled / missing_host / malformed_host / malformed_subdomain / unknown_slug / slug_banned / slug_released / unknown_host, the domain's blocking reason, or null when servable.",
          }),
          slug: str({ description: "Present for system/tenant/gone/not_found slug verdicts." }),
          domain: str({ description: "Present for custom_domain verdicts." }),
          tenantId: str({ description: "Present only when servable." }),
        })),
    },
  },
  "GET /api/v1/domains/audit": {
    summary: "Domains module audit log (ops)",
    responses: {
      "200": ok("In-process audit entries for slug/domain actions.", obj(["audit"], {
        audit: arr(obj(
          ["id", "at", "actorId", "tenantId", "action", "entity",
            "entityId", "detail"],
          {
            id: str(),
            at: dateTime(),
            actorId: nullableStr(),
            tenantId: nullableStr(),
            action: str({ description: "e.g. slug.claimed, domain.verified, domain.routing_confirmed." }),
            entity: str(),
            entityId: str(),
            detail: { type: "object", additionalProperties: true },
          })),
      })),
    },
  },
  "GET /api/v1/domains/kill-switch": {
    summary: "Domains kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and history. Own-record reads and release/remove stay available; resolution is gated.", killSwitchSnapshot(DOMAINS_FLAGS)),
    },
  },
  "POST /api/v1/domains/kill-switch": {
    summary: "Toggle a domains kill-switch flag (ops)",
    requestBody: infraKillSwitchBody(DOMAINS_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(DOMAINS_FLAGS)),
      "400": err("400 INVALID_FIELD (value not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
