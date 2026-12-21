// API-contract service (steps 171-175): version registry + contract
// test results + publish gate. Developer writes the contract, QA runs
// contract tests, screens call by the contract. A version is
// immutable once registered; a breaking change without a major bump
// is refused; publish is blocked until a contract-test run against
// the exact version hash passes; a superseded old version can never
// be re-published (old weak rules do not come back). Test results are
// tenant-scoped server-side: the actor's tenant binds the record, a
// supplied tenant id is never trusted.
import { randomUUID } from "node:crypto";
import {
  validateContract, diffContracts, contractHash, compareVersions,
  parseVersion, toOpenApi, canonical,
} from "./contract.js";

export class ApiContractError extends Error {
  constructor(code, status, bn, en, details) {
    super(code);
    this.name = "ApiContractError";
    this.code = code; this.status = status;
    this.messageBnEn = { bn, en };
    if (details) this.details = details;
  }
}
const fail = (code, status, bn, en, details) => {
  throw new ApiContractError(code, status, bn, en, details);
};
const M = {
  unauthorized: ["UNAUTHORIZED", 401, "প্রথমে লগইন করুন।", "Please log in first."],
  forbidden: ["FORBIDDEN", 403, "এই কাজের অনুমতি আপনার নেই।",
    "You do not have permission for this action."],
  notFound: ["NOT_FOUND", 404, "খুঁজে পাওয়া যায়নি।", "Not found."],
  invalid: ["VALIDATION_FAILED", 400, "দেওয়া তথ্য চুক্তি অনুযায়ী ঠিক নয়।",
    "The given information does not satisfy the contract rules."],
  conflict: ["CONFLICT", 409, "এই সংস্করণ আগেই অন্যভাবে নিবন্ধিত আছে।",
    "This version is already registered with different content."],
  blocked: ["PUBLISH_BLOCKED", 409,
    "চুক্তি-পরীক্ষা পাস না হওয়ায় প্রকাশ আটকে আছে।",
    "Publishing is blocked because contract tests have not passed."],
};
const raise = (key, details) => fail(...M[key], details);

const WRITERS = new Set(["platform_admin", "developer"]);
const READERS = new Set(["platform_admin", "developer", "qa"]);
const TESTERS = new Set(["platform_admin", "qa"]);
const MAX_FAILURES_KEPT = 50;

export function createApiContractService({ now = () => new Date() } = {}) {
  const versions = new Map(); // version -> record (immutable contract)
  const testResults = [];     // append-only
  const audit = [];           // append-only, no secrets
  let publishedVersion = null;

  const actorOf = (actor) => {
    if (!actor?.id || !actor?.role) raise("unauthorized");
    return actor;
  };
  const requireRole = (actor, roles) => {
    actorOf(actor);
    if (!roles.has(actor.role)) raise("forbidden");
  };
  const log = (actor, action, version) => audit.push(Object.freeze({
    actorId: actor.id, role: actor.role, action, version,
    at: now().toISOString(),
  }));
  const latest = () => [...versions.values()]
    .sort((a, b) => compareVersions(a.version, b.version)).at(-1) ?? null;
  const publicVersion = (r) => ({
    version: r.version, reason: r.reason, hash: r.hash,
    endpointCount: r.contract.endpoints.length,
    published: r.version === publishedVersion,
    registeredAt: r.registeredAt, registeredBy: r.registeredBy,
  });

  return {
    // Developer registers a new immutable version. Identical
    // re-registration is idempotent (double submit, same result);
    // same version with different content is a conflict, never an
    // overwrite. Breaking change => major bump, or refused here.
    registerVersion(actor, contract) {
      requireRole(actor, WRITERS);
      const issues = validateContract(contract);
      if (issues.length) raise("invalid", { issues });
      const hash = contractHash(contract);
      const existing = versions.get(contract.version);
      if (existing) {
        if (existing.hash === hash)
          return { ...publicVersion(existing), idempotent: true };
        raise("conflict");
      }
      const prev = latest();
      let diff = { breaking: [], nonBreaking: [] };
      if (prev) {
        if (compareVersions(contract.version, prev.version) <= 0)
          raise("invalid", { issues: ["version_must_increase"] });
        diff = diffContracts(prev.contract, contract);
        const [oldMajor] = parseVersion(prev.version);
        const [newMajor] = parseVersion(contract.version);
        if (diff.breaking.length && newMajor <= oldMajor)
          raise("invalid", { issues: ["breaking_change_needs_major_bump"],
            breaking: diff.breaking });
      }
      const frozen = JSON.parse(canonical(contract));
      const record = Object.freeze({
        version: contract.version, reason: contract.reason, hash,
        contract: frozen, registeredBy: actor.id,
        registeredAt: now().toISOString(),
      });
      versions.set(record.version, record);
      log(actor, "contract.register", record.version);
      return { ...publicVersion(record), diff };
    },

    // QA records a contract-test run against an exact version. The
    // tenant is bound from the actor; asking for another tenant is
    // refused, and failure notes are capped and stripped of anything
    // secret-shaped before they are kept.
    recordTestResult(actor, input = {}) {
      requireRole(actor, TESTERS);
      const record = versions.get(input.version);
      if (!record) raise("notFound");
      const tenantId = actor.tenantId ?? null;
      if (input.tenantId !== undefined && input.tenantId !== tenantId)
        raise("forbidden");
      const { passed, failed } = input;
      if (!Number.isInteger(passed) || passed < 0 ||
          !Number.isInteger(failed) || failed < 0 || passed + failed === 0)
        raise("invalid", { issues: ["passed_failed_counts_required"] });
      if (input.contractHash !== undefined &&
          input.contractHash !== record.hash)
        raise("invalid", { issues: ["test_run_against_wrong_hash"] });
      const failures = (Array.isArray(input.failures) ? input.failures : [])
        .slice(0, MAX_FAILURES_KEPT)
        .map((f) => String(f).slice(0, 200))
        .filter((f) => !/(password|secret|token|bearer|cookie)/i.test(f));
      const result = Object.freeze({
        id: randomUUID(), version: record.version,
        contractHash: record.hash, tenantId,
        suite: String(input.suite ?? "contract").slice(0, 80),
        passed, failed, failures: Object.freeze(failures),
        runBy: actor.id, runAt: now().toISOString(),
      });
      testResults.push(result);
      log(actor, "contract.test_result", record.version);
      return { ...result, failures: [...failures] };
    },

    // Publish gate: the latest test run for this exact version/hash
    // must exist and have zero failures. A version older than the
    // currently published one can never go live again.
    publish(actor, version) {
      requireRole(actor, WRITERS);
      const record = versions.get(version);
      if (!record) raise("notFound");
      if (publishedVersion &&
          compareVersions(version, publishedVersion) < 0)
        raise("blocked", { issues: ["superseded_version_cannot_republish"] });
      const runs = testResults.filter((r) => r.version === version &&
        r.contractHash === record.hash);
      const last = runs.at(-1);
      if (!last) raise("blocked", { issues: ["no_contract_test_run"] });
      if (last.failed > 0)
        raise("blocked", { issues: ["contract_tests_failing"],
          failed: last.failed });
      publishedVersion = version;
      log(actor, "contract.publish", version);
      return { ...publicVersion(record), published: true };
    },

    listVersions(actor) {
      requireRole(actor, READERS);
      return [...versions.values()]
        .sort((a, b) => compareVersions(a.version, b.version))
        .map(publicVersion);
    },

    // Tenant isolation: a tenant-bound QA/developer sees only their
    // own tenant's runs; platform_admin (no tenant) sees all.
    listTestResults(actor, { version } = {}) {
      requireRole(actor, READERS);
      const tenantId = actor.role === "platform_admin"
        ? undefined : (actor.tenantId ?? null);
      return testResults
        .filter((r) => (version ? r.version === version : true))
        .filter((r) => tenantId === undefined || r.tenantId === tenantId)
        .map((r) => ({ ...r, failures: [...r.failures] }));
    },

    // The public document is generated from the PUBLISHED contract
    // only: an unpublished draft (or a path outside the contract)
    // is never advertised. Nothing published = honest not-found.
    openApiDocument() {
      if (!publishedVersion) raise("notFound");
      return toOpenApi(versions.get(publishedVersion).contract);
    },
    publishedContract() {
      return publishedVersion
        ? versions.get(publishedVersion).contract : null;
    },
    auditLog(actor) {
      requireRole(actor, new Set(["platform_admin"]));
      return audit.map((a) => ({ ...a }));
    },
  };
}
