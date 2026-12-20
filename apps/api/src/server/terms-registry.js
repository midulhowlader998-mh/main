/**
 * Versioned terms registry (Wave 22 Dev5) — the minimal real
 * structure behind the TERMS_VERSION placeholder.
 *
 * Today three places hardcode the string "v1": web registration
 * (apps/web/src/register.js), mobile (apps/mobile/src/api-client.js)
 * and the identity service config (acceptedTermsVersions: ["v1"],
 * currentTermsVersion: "v1"). Registration already refuses a version
 * the server does not accept and stores the accepted version on the
 * account — what was missing is a registry that knows which versions
 * exist, which one is effective, and records acceptance as data
 * instead of a magic string. This is that registry.
 *
 * Honest limits, stated plainly:
 *  - NO legal text lives here and none is invented. A version record
 *    carries a `contentRef` (where the approved text will live) and
 *    `placeholder: true` until real approved text is attached. The
 *    seeded "v1" is exactly that placeholder: it names the version
 *    clients already send, not a document anybody approved.
 *  - Wave 23: wired into identity. The server injects
 *    createDefaultTermsRegistry() into IdentityService
 *    (wiring.js); registration reads current/accepted versions
 *    from the registry and records each acceptance in it, and
 *    GET /api/v1/identity/terms serves the current version with
 *    its placeholder flag. In database mode postgres-wiring
 *    hydrates the registry from platform_terms_* (identity
 *    migration 0005, seeded v1 placeholder) and writes every
 *    acceptance through. Web/mobile still send the literal "v1"
 *    they were built with — which is exactly the registry's
 *    effective version today; when a v2 becomes effective those
 *    clients must read the terms endpoint instead.
 *  - Acceptance records are append-only; in-memory mode keeps
 *    them in process (lost on restart, like the rest of that
 *    mode), database mode persists them. TERMS_REGISTRY_SQL below
 *    is the design shape; the applied migration is identity 0005.
 */

export const TERMS_STATUSES = Object.freeze(["draft", "effective", "retired"]);

export class TermsRegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TermsRegistryError";
    this.code = code;
  }
}

const fail = (code, message) => { throw new TermsRegistryError(code, message); };

function requireVersionString(version) {
  // Same bound identity validation enforces on termsVersion
  // (validation.ts requireTermsAccepted: non-blank, <= 64, no
  // whitespace/control), so a registry version can never be one
  // registration would refuse on shape alone.
  if (typeof version !== "string" || version.trim() !== version ||
      version.length === 0 || version.length > 64 ||
      /[\u0000-\u0020\u007f]/.test(version)) {
    fail("TERMS_VERSION_INVALID",
      "terms version must be a non-blank string of at most 64 chars, no whitespace");
  }
  return version;
}

export class TermsRegistry {
  #versions = new Map(); // version -> record
  #acceptances = [];     // append-only acceptance records

  constructor({ now = () => new Date().toISOString() } = {}) {
    this.now = now;
  }

  /**
   * Register a terms version. `contentRef` names where the approved
   * text lives (URL/document id); without one the version is a
   * placeholder and is marked as such forever in its record — a
   * placeholder can be effective (clients already consent to "v1")
   * but can never masquerade as approved legal text.
   */
  registerVersion({ version, contentRef = null, effectiveFrom = null } = {}) {
    requireVersionString(version);
    if (this.#versions.has(version)) {
      fail("TERMS_VERSION_EXISTS", `terms version already registered: ${version}`);
    }
    if (contentRef !== null &&
        (typeof contentRef !== "string" || !contentRef.trim())) {
      fail("TERMS_CONTENT_REF_INVALID", "contentRef must be a non-blank string or null");
    }
    if (effectiveFrom !== null && Number.isNaN(Date.parse(effectiveFrom))) {
      fail("TERMS_EFFECTIVE_FROM_INVALID", "effectiveFrom must be an ISO timestamp or null");
    }
    const record = {
      version,
      status: "draft",
      contentRef,
      placeholder: contentRef === null,
      effectiveFrom,
      registeredAt: this.now(),
      retiredAt: null,
    };
    this.#versions.set(version, record);
    return { ...record };
  }

  /**
   * Make a version the effective one. The previously effective
   * version retires at the same instant (exactly one effective
   * version at any time — consent must name one current text).
   * `acceptPreviousUntil` optionally keeps the retired version
   * acceptable for consent until that instant (grace window for
   * clients still showing it); without it, only the effective
   * version is accepted, matching today's ["v1"] behaviour.
   */
  makeEffective(version, { effectiveFrom = null, acceptPreviousUntil = null } = {}) {
    requireVersionString(version);
    const record = this.#versions.get(version);
    if (!record) fail("TERMS_VERSION_UNKNOWN", `unknown terms version: ${version}`);
    if (record.status === "retired") {
      fail("TERMS_VERSION_RETIRED",
        `retired terms version cannot become effective again: ${version}`);
    }
    if (acceptPreviousUntil !== null &&
        Number.isNaN(Date.parse(acceptPreviousUntil))) {
      fail("TERMS_GRACE_INVALID", "acceptPreviousUntil must be an ISO timestamp or null");
    }
    const at = effectiveFrom ?? this.now();
    if (Number.isNaN(Date.parse(at))) {
      fail("TERMS_EFFECTIVE_FROM_INVALID", "effectiveFrom must be an ISO timestamp");
    }
    for (const other of this.#versions.values()) {
      if (other.status === "effective" && other.version !== version) {
        other.status = "retired";
        other.retiredAt = at;
        other.acceptedUntil = acceptPreviousUntil;
      }
    }
    record.status = "effective";
    record.effectiveFrom = at;
    record.acceptedUntil = null;
    return { ...record };
  }

  /** Retire a version without a successor (no effective version remains). */
  retireVersion(version) {
    requireVersionString(version);
    const record = this.#versions.get(version);
    if (!record) fail("TERMS_VERSION_UNKNOWN", `unknown terms version: ${version}`);
    if (record.status === "retired") {
      fail("TERMS_VERSION_RETIRED", `terms version already retired: ${version}`);
    }
    record.status = "retired";
    record.retiredAt = this.now();
    record.acceptedUntil = null;
    return { ...record };
  }

  getVersion(version) {
    const record = this.#versions.get(version);
    return record ? { ...record } : null;
  }

  listVersions() {
    return [...this.#versions.values()].map((r) => ({ ...r }));
  }

  /** The one effective version record, or null when none is effective. */
  currentVersion() {
    for (const record of this.#versions.values()) {
      if (record.status === "effective") return { ...record };
    }
    return null;
  }

  /**
   * Versions consent is currently accepted for: the effective one,
   * plus a retired one still inside its grace window. Draft and
   * fully-retired versions are never acceptable — consent must name
   * terms the server actually issued (identity design 7.6).
   */
  acceptedVersions(at = this.now()) {
    const atMs = Date.parse(at);
    const accepted = [];
    for (const record of this.#versions.values()) {
      if (record.status === "effective") accepted.push(record.version);
      else if (record.status === "retired" && record.acceptedUntil &&
               atMs <= Date.parse(record.acceptedUntil)) {
        accepted.push(record.version);
      }
    }
    return accepted;
  }

  isAccepted(version, at = this.now()) {
    return this.acceptedVersions(at).includes(version);
  }

  /**
   * The exact config shape identity already consumes
   * (types.ts IdentityConfig). Throws when nothing is effective:
   * a server with no current terms must not silently accept consent
   * to nothing.
   */
  identityTermsConfig(at = this.now()) {
    const current = this.currentVersion();
    if (!current) {
      fail("TERMS_NONE_EFFECTIVE", "no terms version is effective");
    }
    return {
      currentTermsVersion: current.version,
      acceptedTermsVersions: this.acceptedVersions(at),
    };
  }

  /**
   * Record one account's acceptance of a version. Append-only: a
   * later acceptance of a newer version adds a record, never
   * rewrites history. Refuses versions consent is not accepted for,
   * so the record can never claim agreement to draft/retired terms.
   */
  recordAcceptance({ accountId, version, at = null, source = "registration" } = {}) {
    requireVersionString(version);
    if (typeof accountId !== "string" || !accountId.trim()) {
      fail("TERMS_ACCOUNT_REQUIRED", "acceptance record requires an accountId");
    }
    const acceptedAt = at ?? this.now();
    if (Number.isNaN(Date.parse(acceptedAt))) {
      fail("TERMS_ACCEPTED_AT_INVALID", "at must be an ISO timestamp");
    }
    if (!this.isAccepted(version, acceptedAt)) {
      fail("TERMS_VERSION_NOT_ACCEPTED",
        `terms version is not currently accepted: ${version}`);
    }
    const record = {
      accountId, version, acceptedAt,
      source: typeof source === "string" && source ? source : "registration",
      placeholder: this.#versions.get(version).placeholder,
    };
    this.#acceptances.push(record);
    return { ...record };
  }

  acceptancesFor(accountId) {
    return this.#acceptances
      .filter((r) => r.accountId === accountId)
      .map((r) => ({ ...r }));
  }

  /** Latest acceptance per account, or null when never accepted. */
  latestAcceptance(accountId) {
    const mine = this.acceptancesFor(accountId);
    return mine.length ? mine[mine.length - 1] : null;
  }

  /** True when the account's latest acceptance names the effective version. */
  hasAcceptedCurrent(accountId) {
    const current = this.currentVersion();
    if (!current) return false;
    return this.latestAcceptance(accountId)?.version === current.version;
  }

  snapshot() {
    return {
      versions: this.listVersions(),
      acceptances: this.#acceptances.map((r) => ({ ...r })),
    };
  }

  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.versions) ||
        !Array.isArray(snapshot.acceptances)) {
      fail("TERMS_SNAPSHOT_INVALID", "snapshot needs versions[] and acceptances[]");
    }
    this.#versions = new Map(snapshot.versions.map((r) => [r.version, { ...r }]));
    this.#acceptances = snapshot.acceptances.map((r) => ({ ...r }));
    return this.snapshot();
  }
}

/**
 * The registry as it stands today: "v1" effective, placeholder
 * explicitly marked, no contentRef because no approved legal text
 * exists yet. This is the honest replacement for the bare
 * TERMS_VERSION = "v1" string — same version, now with state.
 */
export function createDefaultTermsRegistry(options = {}) {
  const registry = new TermsRegistry(options);
  registry.registerVersion({ version: "v1", contentRef: null });
  registry.makeEffective("v1");
  return registry;
}

/**
 * Durable shape, applied by identity migration 0005 (Wave 23).
 * Platform-
 * global tables: deny-all RLS (ENABLE+FORCE, no policy), service
 * role only, same classification as kill-switch history. Acceptance
 * rows are append-only; the placeholder flag is stored so a consent
 * record can never later be read as agreement to approved text.
 */
export const TERMS_REGISTRY_SQL = `-- terms registry (Wave 22 design; applied by identity
-- migration 0005_sec35_mfa_challenge_kill_switch_terms.sql).
BEGIN;
CREATE TABLE platform_terms_versions (
  version TEXT PRIMARY KEY CHECK (char_length(btrim(version)) BETWEEN 1 AND 64),
  status TEXT NOT NULL CHECK (status IN ('draft', 'effective', 'retired')),
  content_ref TEXT,
  placeholder BOOLEAN NOT NULL DEFAULT true,
  effective_from TIMESTAMPTZ,
  accepted_until TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at TIMESTAMPTZ,
  CHECK (placeholder OR content_ref IS NOT NULL)
);
CREATE UNIQUE INDEX platform_terms_one_effective
  ON platform_terms_versions (status) WHERE status = 'effective';
CREATE TABLE platform_terms_acceptances (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id TEXT NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  version TEXT NOT NULL REFERENCES platform_terms_versions (version),
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'registration',
  placeholder BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX platform_terms_acceptances_account_idx
  ON platform_terms_acceptances (account_id, id DESC);
ALTER TABLE platform_terms_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances FORCE ROW LEVEL SECURITY;
COMMIT;
`;
