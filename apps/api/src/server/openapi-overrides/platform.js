/**
 * platform/observability/backup/design OpenAPI schema overrides
 * (steps 141-165, 12 operations; steps 166-190, 15 operations;
 * steps 191-200, 5 operations). Provenance/honesty rules are in
 * the aggregator header, ../openapi-overrides.js. Honest defaults
 * are documented as implemented: backup ports unbound (run 503),
 * restore environment unbound (drill 503), alert delivery
 * not_configured, category rate limit replacing the old login IP
 * buckets. Screen models are free-form objects (bn/en labels,
 * >=44px touch targets) whose exact fields are the modules' screen
 * contracts.
 */
import {
  arr, bool, enumOf, err, int, jsonBody, nullableStr, num, obj, ok,
  queryParam, str,
} from "./helpers.js";

const screen = {
  type: "object", additionalProperties: true,
  description: "Pure screen model (bn/en labels, text labels not colour-only, touch targets >=44px).",
};
const localeParam = queryParam("locale", { type: "string" },
  "\"en\" for English labels; anything else means Bangla.");

const rateRule = obj(
  ["id", "category", "limit", "windowMs", "ipLimit", "tenantLimit",
    "enabled", "sensitive", "version"],
  {
    id: str(), category: enumOf(["login", "search", "upload", "payment", "general"]),
    limit: int({ minimum: 1 }), windowMs: int({ minimum: 1000 }),
    ipLimit: int({ minimum: 1 }), tenantLimit: int({ minimum: 1 }),
    enabled: bool(), sensitive: bool(), version: int({ minimum: 1 }),
    updatedAt: nullableStr(), updatedBy: nullableStr(),
  });

const backupRun = obj(
  ["id", "status", "trigger", "startedAt", "artifact", "verifications"],
  {
    id: str(),
    status: enumOf(["running", "awaiting_verification", "verified",
      "failed", "verification_failed", "pruned"]),
    trigger: enumOf(["manual", "scheduled"]),
    startedAt: str(), finishedAt: nullableStr(),
    verifiedAt: nullableStr(), errorCode: nullableStr(),
    artifact: {
      type: ["object", "null"], additionalProperties: true,
      description: "Metadata only: status/size/fileCount/sha256/keyId/encryption. Never storage location, content or key material.",
    },
    verifications: arr({ type: "object", additionalProperties: true }),
  });

const drill = obj(
  ["id", "backupArtifactId", "environmentId", "status", "checks",
    "teardown", "alert"],
  {
    id: str(), backupArtifactId: str(), environmentId: str(),
    status: enumOf(["running", "passed", "failed", "incomplete",
      "teardown_failed"]),
    checks: arr(obj(["key", "status"], {
      key: str(),
      status: enumOf(["pass", "fail", "blocked"]),
    })),
    teardown: { type: "object", additionalProperties: true },
    alert: bool(),
    manifest: { type: "object", additionalProperties: true },
    startedAt: str(), finishedAt: nullableStr(),
  });

export const PLATFORM_OVERRIDES = Object.freeze({
  // ---- steps 141-145 rate limit ----
  "GET /api/v1/admin/rate-limits": {
    summary: "Platform: category rate-limit rules, abuse events and audit",
    parameters: [localeParam],
    responses: {
      "200": ok("Five category rules (login/search/upload/payment/general), deduplicated abuse events (hashes only), rule-change audit, middlewareEnabled and sharedStore honesty flags, plus the admin screen model.",
        obj(["rules", "abuseEvents", "audit", "screen",
          "middlewareEnabled", "sharedStore"], {
          rules: arr(rateRule),
          abuseEvents: arr({ type: "object", additionalProperties: true }),
          audit: arr({ type: "object", additionalProperties: true }),
          screen, middlewareEnabled: bool(), sharedStore: bool(),
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
    },
  },
  "PATCH /api/v1/admin/rate-limits/:id": {
    summary: "Platform: change one category rate-limit rule (immediate effect)",
    parameters: [localeParam],
    requestBody: jsonBody({ type: "object", properties: {
      limit: int({ minimum: 1, maximum: 100000 }),
      windowMs: int({ minimum: 1000, maximum: 86400000 }),
      ipLimit: int({ minimum: 1, maximum: 100000 }),
      tenantLimit: int({ minimum: 1, maximum: 100000 }),
      enabled: bool({
        description: "Sensitive categories (login/search/upload/payment) cannot be disabled.",
      }),
      expectedVersion: int({ minimum: 1,
        description: "Optimistic concurrency: mismatch is 409 VERSION_CONFLICT." }),
    } }, "Only the named fields are read; role/tenantId are ignored. Counts are kept, so lowering bites on the next request and raising frees at once."),
    responses: {
      "200": ok("The updated rule plus the admin screen model.",
        obj(["rule", "screen", "middlewareEnabled", "sharedStore"], {
          rule: rateRule, screen,
          middlewareEnabled: bool(), sharedStore: bool(),
        })),
      "400": err("400 VALIDATION_FAILED — bound exceeded or sensitive category disabled."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 NOT_FOUND — unknown rule id."),
      "409": err("409 VERSION_CONFLICT — expectedVersion mismatch."),
      "503": err("503 RATE_LIMIT_UNAVAILABLE — audit port failed; the change was not applied."),
    },
  },

  // ---- steps 146-150 observability ----
  "GET /api/v1/admin/observability/health": {
    summary: "Platform/operations: module health from fresh probes plus metric snapshots",
    parameters: [localeParam],
    responses: {
      "200": ok("Overall status is healthy only when every probed module is fresh-healthy; unmeasured/stale is unknown, missing providers are degraded — never fake green. Probes run fresh on this read.",
        obj(["overall", "modules", "metrics", "droppedErrors", "screen",
          "notifyBound", "auditBound"], {
          overall: enumOf(["healthy", "degraded", "down", "unknown"]),
          modules: arr({ type: "object", additionalProperties: true }),
          metrics: arr({ type: "object", additionalProperties: true }),
          droppedErrors: int({ minimum: 0 }), screen,
          notifyBound: bool(), auditBound: bool(),
        })),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (auditor/member: only platform_admin and operations read the dashboard)."),
      "429": err("429 RATE_LIMITED — per-actor read limit, retryAfterSeconds in details."),
    },
  },
  "GET /api/v1/admin/observability/errors": {
    summary: "Platform/operations: collected error events (redacted at write time)",
    parameters: [
      localeParam,
      queryParam("module", { type: "string" }, "Exact module filter."),
      queryParam("page", { type: "string" }, "Page number, >=1."),
      queryParam("pageSize", { type: "string" }, "Page size, 1-50."),
    ],
    responses: {
      "200": ok("Fingerprinted error records with counts; secrets/PII were redacted before storage, stack traces are never stored.",
        obj(["total", "page", "pageSize", "droppedErrors", "errors", "screen",
          "notifyBound", "auditBound"], {
          total: int({ minimum: 0 }), page: int({ minimum: 1 }),
          pageSize: int({ minimum: 1, maximum: 50 }),
          droppedErrors: int({ minimum: 0 }),
          errors: arr({ type: "object", additionalProperties: true }),
          screen, notifyBound: bool(), auditBound: bool(),
        })),
      "400": err("400 VALIDATION_FAILED — page/pageSize/module shape."),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN — platform_admin/operations only."),
      "429": err("429 RATE_LIMITED — per-actor read limit."),
    },
  },
  "POST /api/v1/admin/observability/alerts": {
    summary: "Platform: create an alert rule over a real operational metric",
    parameters: [localeParam],
    requestBody: jsonBody({ type: "object",
      required: ["metric", "comparator", "threshold"],
      properties: {
        metric: enumOf(["request_count", "error_count", "queue_length",
          "latency_ms", "active_sessions", "job_failures"], {
          description: "Operational metrics only; revenue/customers are refused (METRIC_NOT_ALLOWED).",
        }),
        comparator: enumOf(["gt", "gte", "lt", "lte"]),
        threshold: num({ minimum: 0 }),
        module: nullableStr(),
        severity: enumOf(["info", "warning", "error", "critical"]),
        cooldownMs: int({ minimum: 0, maximum: 86400000 }),
      } }, "Scope comes from the session actor; body tenantId/role are ignored. Delivery is honest: no notify port is bound by default, so a fired alert reports not_configured, never sent."),
    responses: {
      "201": ok("The created rule, auditStatus (not_configured without an audit port) and the alert screen model.",
        obj(["rule", "auditStatus", "screen", "notifyBound", "auditBound"], {
          rule: { type: "object", additionalProperties: true },
          auditStatus: enumOf(["sent", "failed", "not_configured"]),
          screen, notifyBound: bool(), auditBound: bool(),
        })),
      "400": err("400 METRIC_NOT_ALLOWED or VALIDATION_FAILED."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "429": err("429 RATE_LIMITED — per-actor write limit."),
    },
  },

  // ---- steps 151-155 backup ----
  "POST /api/v1/admin/backup/run": {
    summary: "Platform: run a backup now (stored is not success; verify separately)",
    parameters: [localeParam],
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; a manual run can never be turned into a scheduled one by the body."),
    responses: {
      "201": ok("Run stored encrypted and awaiting_verification — explicitly not verified success yet.",
        obj(["run", "screen", "portsConfigured", "schedulerBound"], {
          run: backupRun, screen,
          portsConfigured: { type: "object", additionalProperties: true },
          schedulerBound: bool(),
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "409": err("409 BACKUP_IN_PROGRESS — one backup at a time."),
      "413": err("413 BACKUP_TOO_LARGE."),
      "429": err("429 RATE_LIMITED — per-actor run limit."),
      "502": err("502 BACKUP_PARTIAL_SNAPSHOT / BACKUP_SOURCE_INVALID / STORAGE_WRITE_FAILED — recorded failed run, never success."),
      "503": err("503 BACKUP_SOURCE_NOT_CONFIGURED / BACKUP_STORAGE_NOT_CONFIGURED / BACKUP_KEY_NOT_CONFIGURED — ports unbound by default; failed run + alert recorded."),
      "507": err("507 STORAGE_FULL — artifact incomplete."),
    },
  },
  "GET /api/v1/admin/backup/runs": {
    summary: "Platform: backup runs, summary and open alerts (metadata only)",
    parameters: [
      localeParam,
      queryParam("limit", { type: "string" }, "Max runs, clamped to 1-100."),
    ],
    responses: {
      "200": ok("Runs with honest states (awaiting_verification is a warning, not success), verified/failed counts, configured-port flags and the status screen model. No download exists for anyone.",
        obj(["runs", "summary", "alerts", "screen", "portsConfigured",
          "schedulerBound"], {
          runs: arr(backupRun),
          summary: { type: "object", additionalProperties: true },
          alerts: arr({ type: "object", additionalProperties: true }),
          screen,
          portsConfigured: { type: "object", additionalProperties: true },
          schedulerBound: bool(),
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
    },
  },
  "POST /api/v1/admin/backup/:id/verify": {
    summary: "Platform: integrity-verify a stored backup (checksum + decrypt + manifest)",
    parameters: [localeParam],
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Verification outcome: verified true only when checksum, decryption and every manifest entry match; otherwise verified false with the failure code.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 NOT_FOUND — unknown run id."),
      "409": err("409 NOT_VERIFIABLE — run has no stored artifact."),
      "429": err("429 RATE_LIMITED — per-actor verify limit."),
      "503": err("503 BACKUP_STORAGE_NOT_CONFIGURED / BACKUP_KEY_NOT_AVAILABLE — state stays unknown, never claimed verified."),
    },
  },

  // ---- steps 156-160 restore drill ----
  "POST /api/v1/admin/restore-drills": {
    summary: "Platform: run a restore drill into an isolated drill- environment",
    parameters: [localeParam],
    requestBody: jsonBody({ type: "object",
      required: ["backupArtifactId", "environmentId"],
      properties: {
        backupArtifactId: str({ minLength: 3, maxLength: 128 }),
        environmentId: str({
          description: "Must match drill-<name>; production/live/main names are refused.",
        }),
        idempotencyKey: nullableStr({
          description: "Same key replays the same drill instead of re-running.",
        }),
      } }, "Status/tableCounts/role/tenantId in the body are ignored: the report is derived server-side from the backup manifest and the checks that actually ran."),
    responses: {
      "201": ok("Drill report with every check recorded (passed only when all checks pass and teardown succeeds; teardown failure is teardown_failed + alert).",
        obj(["drill", "screen", "portsBound"], {
          drill, screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 ENVIRONMENT_NOT_ISOLATED or VALIDATION_FAILED."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 BACKUP_NOT_FOUND."),
      "409": err("409 BACKUP_NOT_VERIFIED / BACKUP_MANIFEST_INCOMPLETE (the wired backup manifest has no table counts or migration version yet) / BACKUP_CONTAINS_SECRETS / DRILL_ALREADY_RUNNING."),
      "429": err("429 RATE_LIMITED — per-actor drill limit."),
      "503": err("503 RESTORE_NOT_CONFIGURED — no isolated restore environment is bound by default; no drill record is created."),
    },
  },
  "GET /api/v1/admin/restore-drills": {
    summary: "Platform/QA/security: restore-drill reports",
    parameters: [
      localeParam,
      queryParam("limit", { type: "string" }, "Max drills."),
    ],
    responses: {
      "200": ok("Drill list with honest states and the list screen model; counts only, never row data.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (member)."),
    },
  },
  "GET /api/v1/admin/restore-drills/:id": {
    summary: "Platform/QA/security: one restore-drill report",
    parameters: [localeParam],
    responses: {
      "200": ok("The drill with every check, expected/actual counts and teardown state.",
        obj(["drill", "screen", "portsBound"], {
          drill, screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown drill id."),
    },
  },

  // ---- steps 161-165 error catalog ----
  "GET /api/v1/admin/errors/catalog": {
    summary: "Platform: the bn+en error-message catalog (read-only)",
    parameters: [localeParam],
    responses: {
      "200": ok("Every catalog code with bn+en title/message/guidance, retryable flag, completeness verdict and any gaps. There is no write route: registration is host-only.",
        obj(["entries", "count", "complete", "problems"], {
          entries: arr(obj(
            ["code", "httpStatus", "category", "retryable", "title",
              "message", "guidance"],
            {
              code: str(), httpStatus: int({ minimum: 400, maximum: 599 }),
              category: str(), retryable: bool(),
              title: { type: "object", additionalProperties: true },
              message: { type: "object", additionalProperties: true },
              guidance: { type: "object", additionalProperties: true },
            })),
          count: int({ minimum: 0 }), complete: bool(),
          problems: arr(str()),
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
    },
  },

  // ---- steps 166-170 accessibility ----
  "GET /api/v1/admin/accessibility/report": {
    summary: "Platform/tenant admin: accessibility check report (read-only)",
    parameters: [localeParam,
      queryParam("tenantId", { type: "string" },
        "Platform admin only: restrict to one tenant. A tenant admin naming another tenant is refused.")],
    responses: {
      "200": ok("Report over host-registered screens and host-run checks only; no registered screen is honest no_data, never all-passing. There is no write route.",
        obj(["data", "screen"], {
          data: { type: "object", additionalProperties: true },
          screen,
        })),
      "401": err("401 UNAUTHENTICATED."),
      "403": err("403 PERMISSION_DENIED — platform_admin or the tenant's owner/admin only; query role is ignored."),
    },
  },

  // ---- steps 171-175 API contract ----
  "GET /api/v1/developer/api-contract/versions": {
    summary: "Platform/QA: API contract versions and docs screen",
    parameters: [localeParam],
    responses: {
      "200": ok("Registered versions (hash, endpoint count, published flag) plus the bn/en docs screen. Empty until a version is registered.",
        obj(["versions", "screen"], {
          versions: arr({ type: "object", additionalProperties: true }),
          screen,
        })),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (auditor/member)."),
    },
  },
  "POST /api/v1/developer/api-contract/versions": {
    summary: "Platform: register an immutable API contract version",
    requestBody: jsonBody({ type: "object", required: ["contract"],
      properties: {
        contract: { type: "object", additionalProperties: true,
          description: "version (semver), reason, endpoints with bn+en summaries, field shapes, error codes, pagination. Secret-shaped fields are refused." },
      } }, "Identical re-registration is idempotent; same version with different content conflicts; a breaking change without a major bump is refused."),
    responses: {
      "201": ok("The registered version with hash, endpoint count and breaking/non-breaking diff.",
        { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED — contract shape, secret field, version not increasing, or breaking change needs a major bump."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required (developer role is not self-granted)."),
      "409": err("409 CONFLICT — version already registered with different content."),
    },
  },
  "POST /api/v1/developer/api-contract/versions/:version/publish": {
    summary: "Platform: publish a contract version (QA-pass gate)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("The published version. A superseded older version can never be re-published.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 NOT_FOUND — unknown version."),
      "409": err("409 PUBLISH_BLOCKED — no contract-test run for this exact version/hash, latest run failing, or superseded version."),
    },
  },
  "GET /api/v1/developer/api-contract/test-results": {
    summary: "Platform/QA: contract test results (tenant-scoped)",
    parameters: [localeParam,
      queryParam("version", { type: "string" }, "Exact version filter.")],
    responses: {
      "200": ok("Runs visible to the actor (QA sees own tenant, admin all) plus the results screen.",
        obj(["results", "screen"], {
          results: arr({ type: "object", additionalProperties: true }),
          screen,
        })),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN — platform_admin/QA only."),
    },
  },
  "POST /api/v1/developer/api-contract/test-results": {
    summary: "QA/platform: record a contract test run",
    requestBody: jsonBody({ type: "object",
      required: ["version", "passed", "failed"],
      properties: {
        version: str(), contractHash: str(),
        suite: str(), passed: int({ minimum: 0 }),
        failed: int({ minimum: 0 }),
        failures: arr(str()),
      } }, "Tenant binds from the session; naming another tenant is refused. Failure notes are capped and secret-shaped notes dropped."),
    responses: {
      "201": ok("The recorded run bound to the exact version hash.",
        { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED — counts missing/empty or run against the wrong hash."),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (auditor/member; the contract writer cannot write their own pass)."),
      "404": err("404 NOT_FOUND — unknown version."),
    },
  },
  "GET /api/v1/developer/api-contract/openapi.json": {
    summary: "Platform/QA: OpenAPI document of the published contract only",
    responses: {
      "200": ok("Generated from the published contract only; drafts and paths outside the contract never appear. This is not the live route-table document at /api/v1/openapi.json.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.audit.read required."),
      "404": err("404 NOT_FOUND — no contract version is published yet."),
    },
  },

  // ---- steps 176-180 data model ----
  "GET /api/v1/admin/data-model": {
    summary: "Platform: registered data-model definitions and counts",
    parameters: [localeParam],
    responses: {
      "200": ok("Core table definitions with scope/relations/hashes, counted totals, validation verdict, live migration status from platform/migrations, and screen models. Read-only; registration is host-side.",
        obj(["data", "screen", "migrationScreen"], {
          data: { type: "object", additionalProperties: true },
          screen, migrationScreen: screen,
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
    },
  },
  "GET /api/v1/admin/data-model/tables/:table": {
    summary: "Platform: one registered table definition",
    parameters: [localeParam],
    responses: {
      "200": ok("The full definition (fields, foreign keys, uniques, checks, indexes) with its hash.",
        obj(["data"], {
          data: { type: "object", additionalProperties: true },
        })),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 NOT_FOUND — table not registered."),
    },
  },

  // ---- steps 181-190 migrations + rollback ----
  "GET /api/v1/admin/migrations/status": {
    summary: "Platform/QA/security: migration and rollback status (role-scoped)",
    parameters: [localeParam,
      queryParam("limit", { type: "string" },
        "Rollback plans/runs page size, 1-100.")],
    responses: {
      "200": ok("Platform admin receives migrations + rollback sections; QA/auditor receive the rollback section only. Backup state is measured from the real backup service; portsBound says which ports are honestly unbound. No apply route exists.",
        { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED — limit outside 1-100."),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (member)."),
      "429": err("429 RATE_LIMITED — per-actor status limit."),
    },
  },
  "POST /api/v1/admin/migrations/rollback/gate": {
    summary: "Platform: rollback release gate for one migration descriptor",
    requestBody: jsonBody({ type: "object", required: ["migration"],
      properties: {
        migration: { type: "object", additionalProperties: true,
          description: "version, sequence, checksum, changes, dataLossDeclared, downRef/downChecksum or waiver. Raw SQL is never accepted; unknown fields are dropped." },
      } }, "Classification is derived server-side: reversible, reversible_with_data_loss or irreversible (restore-from-backup decision)."),
    responses: {
      "200": ok("Gate verdict with classification, data-loss declaration check and blockers.",
        obj(["gate", "portsBound"], {
          gate: { type: "object", additionalProperties: true },
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 VALIDATION_FAILED — descriptor shape."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
    },
  },
  "POST /api/v1/admin/migrations/rollback/plans": {
    summary: "Platform: create an ordered, hash-bound rollback plan",
    requestBody: jsonBody({ type: "object", required: ["applied"],
      properties: {
        applied: arr({ type: "object", additionalProperties: true }),
        targetVersion: nullableStr(),
        backupArtifactId: nullableStr(),
        requestedVersions: arr(str()),
      } }, "Exact reverse order only; a caller order that skips or reorders is refused, never silently fixed. Body role/tenant/status are ignored."),
    responses: {
      "201": ok("The plan with decision (down_migration or restore_from_backup), declared data loss and screen model.",
        obj(["plan", "screen", "portsBound"], {
          plan: { type: "object", additionalProperties: true },
          screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 VALIDATION_FAILED / ORDER_VIOLATION / TARGET_NOT_APPLIED / NOTHING_TO_ROLLBACK."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "409": err("409 PLAN_BLOCKED / BACKUP_REQUIRED / BACKUP_NOT_VERIFIED / BACKUP_VERSION_MISMATCH (wired backup manifest has no migration version yet)."),
      "503": err("503 BACKUP_NOT_CONFIGURED — backup port unbound."),
    },
  },
  "GET /api/v1/admin/migrations/rollback/plans/:id": {
    summary: "Platform/QA/security: one rollback plan",
    parameters: [localeParam],
    responses: {
      "200": ok("The plan with steps, data loss, drill state and screen model.",
        obj(["plan", "screen", "portsBound"], {
          plan: { type: "object", additionalProperties: true },
          screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 PERMISSION_DENIED or FORBIDDEN."),
      "404": err("404 PLAN_NOT_FOUND."),
    },
  },
  "POST /api/v1/admin/migrations/rollback/plans/:id/drill": {
    summary: "QA/platform: drill a rollback plan on an isolated copy",
    requestBody: jsonBody({ type: "object",
      required: ["environmentId"],
      properties: {
        environmentId: str({
          description: "Must match copy-<name> or drill-<name>; production/live names are refused." }),
      } }, "Order, counts against declared loss and core flow must all pass; the drill is bound to the plan hash."),
    responses: {
      "200": ok("The plan with drill checks recorded (passed only when order, counts and core flow all pass).",
        obj(["plan", "screen", "portsBound"], {
          plan: { type: "object", additionalProperties: true },
          screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 ENVIRONMENT_NOT_ISOLATED or VALIDATION_FAILED."),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (auditor/member)."),
      "404": err("404 PLAN_NOT_FOUND."),
      "409": err("409 PLAN_ALREADY_EXECUTED."),
      "429": err("429 RATE_LIMITED — drill bucket, separate from execute."),
      "503": err("503 DRILL_NOT_CONFIGURED — no isolated drill environment is bound by default; plan unchanged."),
    },
  },
  "POST /api/v1/admin/migrations/rollback/plans/:id/execute": {
    summary: "Platform: execute a drilled, approved rollback plan",
    requestBody: jsonBody({ type: "object", properties: {
        approvalId: nullableStr(),
        idempotencyKey: nullableStr(),
        acknowledgeDataLoss: bool(),
      } }, "Approval is bound to the plan hash and the approver must differ from the requester. Audit is written before execution starts."),
    responses: {
      "200": ok("The run: succeeded only after count + core-flow verification; partial failure is partial_failed with completed/remaining steps, never success.",
        obj(["run", "screen", "portsBound"], {
          run: { type: "object", additionalProperties: true },
          screen,
          portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 VALIDATION_FAILED or DATA_LOSS_NOT_ACKNOWLEDGED."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required; SELF_APPROVAL_FORBIDDEN for own approval."),
      "404": err("404 PLAN_NOT_FOUND."),
      "409": err("409 DRILL_REQUIRED / PLAN_ALREADY_EXECUTED / APPROVAL_INVALID / IDEMPOTENCY_CONFLICT / ROLLBACK_ALREADY_RUNNING."),
      "429": err("429 RATE_LIMITED — execute bucket."),
      "503": err("503 APPROVAL_NOT_CONFIGURED / EXECUTOR_NOT_CONFIGURED / AUDIT_NOT_CONFIGURED — ports unbound by default; nothing executes."),
    },
  },

  // ---- steps 191-195 kill switch ----
  "GET /api/v1/admin/flags": {
    summary: "Platform/QA/security: central kill-switch list",
    parameters: [localeParam,
      queryParam("limit", { type: "string" }, "Page size for the flag list.")],
    responses: {
      "200": ok("Host-seeded flags only (empty until the host declares real features; no security check has a switch), with screen model and portsBound. Registration is host-only, there is no create route.",
        obj(["flags", "screen", "portsBound"], {
          flags: arr({ type: "object", additionalProperties: true }),
          screen, portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 PERMISSION_DENIED (no platform.audit.read) or FORBIDDEN (member; architect role is not self-granted)."),
    },
  },
  "PATCH /api/v1/admin/flags/:key": {
    summary: "Platform: toggle one kill switch (audited, version-checked)",
    requestBody: jsonBody({ type: "object",
      required: ["enabled", "reason", "expectedVersion"],
      properties: {
        enabled: bool(), reason: str({ minLength: 10, maxLength: 500,
          description: "Admin-internal reason; secret-shaped text is refused and users never see it." }),
        expectedVersion: int({ minimum: 1 }),
        scope: enumOf(["global", "tenant"]),
        tenantId: nullableStr({ description: "Tenant-exception target only; a global kill cannot be reopened per tenant." }),
        idempotencyKey: nullableStr(),
      } }, "Body role/status are ignored. Same-state change is an honest no-op."),
    responses: {
      "200": ok("The change record (who/why/previous state), updated flag, released held jobs, screen and portsBound.",
        { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED — reason/enabled/version shape."),
      "403": err("403 PERMISSION_DENIED — platform.kill_switch.toggle required; SECURITY_FLAG_FORBIDDEN for security-named keys."),
      "404": err("404 FLAG_NOT_FOUND — no such host-seeded switch."),
      "409": err("409 VERSION_CONFLICT / TENANT_EXCEPTION_NOT_ALLOWED / GLOBAL_DISABLED / IDEMPOTENCY_CONFLICT."),
      "429": err("429 RATE_LIMITED — change attempts per hour."),
      "503": err("503 AUDIT_NOT_CONFIGURED / AUDIT_UNAVAILABLE — no host audit port bound by default; state does not move."),
    },
  },
  "GET /api/v1/flags/effective": {
    summary: "Signed-in user: effective feature state for own tenant",
    parameters: [localeParam],
    responses: {
      "200": ok("Per-flag enabled state + bn/en honest disabled message for the session tenant only; no reasons, no other tenant's exceptions.",
        obj(["tenantId", "flags", "screen", "portsBound"], {
          tenantId: nullableStr(),
          flags: arr({ type: "object", additionalProperties: true }),
          screen, portsBound: { type: "object", additionalProperties: true },
        })),
      "401": err("401 UNAUTHENTICATED."),
    },
  },

  // ---- steps 196-200 secret protection ----
  "GET /api/v1/admin/secrets/status": {
    summary: "Platform/security: secret status (values never shown or read)",
    parameters: [localeParam],
    responses: {
      "200": ok("Declared secrets with state/version/consumers and counted totals; empty (declared 0) until the host declares real keys. Status uses vault describe only, never reads a value.",
        obj(["secrets", "counts", "screen", "portsBound"], {
          secrets: arr({ type: "object", additionalProperties: true }),
          counts: { type: "object", additionalProperties: true },
          screen, portsBound: { type: "object", additionalProperties: true },
        })),
      "403": err("403 PERMISSION_DENIED — platform.audit.export required (admin/auditor only; ops refused)."),
    },
  },
  "POST /api/v1/admin/secrets/rotate": {
    summary: "Platform: rotate one secret (new value placed in vault out-of-band)",
    requestBody: jsonBody({ type: "object",
      required: ["name", "environment"],
      properties: {
        name: str({ pattern: "^[A-Z][A-Z0-9_]{2,80}$" }),
        environment: enumOf(["production", "staging", "development", "test"]),
        emergency: bool({ description: "Leak-suspected rotation: old version revoked first, state degraded until consumers ack." }),
        idempotencyKey: nullableStr(),
      } }, "A value-bearing field (value/secret/token/password/apiKey/key...) anywhere in the body is rejected 400 SECRET_VALUE_IN_REQUEST, never accepted or logged."),
    responses: {
      "200": ok("Rotation outcome: completed only after verify + every consumer ack + old revoked + isValid(old)=false verified; otherwise rotation_incomplete/degraded/rotation_unverified, never fake success.",
        obj(["rotation", "screen", "portsBound"], {
          rotation: { type: "object", additionalProperties: true },
          screen, portsBound: { type: "object", additionalProperties: true },
        })),
      "400": err("400 SECRET_VALUE_IN_REQUEST / VALIDATION_FAILED."),
      "403": err("403 PERMISSION_DENIED — platform.system.configure required."),
      "404": err("404 SECRET_NOT_DECLARED."),
      "409": err("409 NO_NEW_VERSION / ROTATION_ALREADY_RUNNING / IDEMPOTENCY_CONFLICT / ENVIRONMENT_KEY_REUSE."),
      "429": err("429 RATE_LIMITED — rotate attempts per hour."),
      "503": err("503 VAULT_NOT_CONFIGURED / VAULT_UNAVAILABLE / CONSUMER_NOT_CONFIGURED / AUDIT_NOT_CONFIGURED — no vault/provider bound by default."),
    },
  },

});
