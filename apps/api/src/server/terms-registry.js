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
 *    is the design shape; the applied migrations are identity
 *    0005 (tables) and 0006 (content hash / consent kind).
 *
 * Wave 26: operator admin routes exist — GET
 * /api/v1/identity/terms/versions (platform.audit.read),
 * POST .../terms/versions and POST .../terms/versions/:version/
 * effective (platform.terms.manage, super-admin only). Admin
 * registration accepts real versions only (contentRef + hash,
 * content verified when supplied); a placeholder can neither be
 * created there nor edited into a real version. In database mode
 * every admin change writes all version rows back in one
 * transaction (retired before effective) before success is
 * reported, rolling the registry back on failure; boot still
 * never writes, so an empty table hydrates the default v1 in
 * memory until the first admin change syncs it. No admin UI yet.
 *
 * SEC-36 (Wave 25): placeholder consent is named as such on every
 * path — acceptance records carry consentKind
 * "placeholder-consent" (vs "terms-consent" for a real version),
 * readiness fails while the effective version is a placeholder,
 * and a real version can only become effective when the operator
 * supplies contentRef + a SHA-256 contentHash that the actual
 * content verifies against. A placeholder acceptance never counts
 * toward a real version: re-consent is required. The legal text
 * itself remains the operator's to write and approve; nothing
 * here invents it.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const TERMS_STATUSES = Object.freeze(["draft", "effective", "retired"]);

export class TermsRegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TermsRegistryError";
    this.code = code;
  }
}

const fail = (code, message) => { throw new TermsRegistryError(code, message); };

/** Consent kinds: placeholder consent is never dressed as the real thing. */
export const TERMS_CONSENT_KINDS = Object.freeze([
  "placeholder-consent", "terms-consent",
]);

export function consentKindFor(placeholder) {
  return placeholder ? "placeholder-consent" : "terms-consent";
}

/**
 * Canonical content hash: "sha256:<64 lowercase hex>" over the exact
 * bytes of the approved text (UTF-8 for strings). The operator
 * computes this over the document at contentRef; the registry only
 * ever verifies, it never authors or stores the text.
 */
export function hashTermsContent(content) {
  if (typeof content !== "string" && !Buffer.isBuffer(content) &&
      !(content instanceof Uint8Array)) {
    fail("TERMS_CONTENT_INVALID", "terms content must be a string or bytes");
  }
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

/** Accept "sha256:<hex>" or bare hex; store canonical, refuse the rest. */
export function normalizeTermsContentHash(contentHash) {
  if (typeof contentHash !== "string") return null;
  const match = /^(?:sha256:)?([0-9a-fA-F]{64})$/.exec(contentHash.trim());
  return match ? `sha256:${match[1].toLowerCase()}` : null;
}

function hashMatches(content, canonicalHash) {
  const actual = Buffer.from(hashTermsContent(content));
  const expected = Buffer.from(canonicalHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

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
   * but can never masquerade as approved legal text. With a
   * contentRef the operator must also pin `contentHash`
   * (hashTermsContent of the approved text); passing `content`
   * verifies it immediately, otherwise verification is required
   * before the version can become effective (makeEffective).
   * Versions are immutable: real text lands as a NEW version,
   * never by editing a placeholder in place.
   */
  registerVersion({
    version, contentRef = null, contentHash = null, content = null,
    effectiveFrom = null,
  } = {}) {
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
    // SEC-36: a version is either an honest placeholder (no ref, no
    // hash, no content) or a real version pinned by contentRef +
    // SHA-256 hash. A bare contentRef string no longer makes a
    // version "real" — the hash is what consent later pins to, and
    // supplied content must verify against it right here.
    let canonicalHash = null;
    let contentVerified = false;
    if (contentRef === null) {
      if (contentHash !== null || content !== null) {
        fail("TERMS_CONTENT_REF_REQUIRED",
          "contentHash/content require a contentRef; a placeholder carries neither");
      }
    } else {
      canonicalHash = normalizeTermsContentHash(contentHash);
      if (!canonicalHash) {
        fail("TERMS_CONTENT_HASH_REQUIRED",
          "a non-placeholder terms version requires contentHash " +
          "(sha256:<64 hex> of the approved text at contentRef)");
      }
      if (content !== null) {
        if (!hashMatches(content, canonicalHash)) {
          fail("TERMS_CONTENT_HASH_MISMATCH",
            "supplied terms content does not hash to contentHash; version not registered");
        }
        contentVerified = true;
      }
    }
    const record = {
      version,
      status: "draft",
      contentRef,
      contentHash: canonicalHash,
      contentVerified,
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
  makeEffective(version, {
    effectiveFrom = null, acceptPreviousUntil = null, content = null,
  } = {}) {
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
    // SEC-36: a real version becomes effective only once its actual
    // content has verified against the pinned hash. Mismatch (or
    // no content to verify) refuses and changes nothing — the
    // previous version stays effective.
    if (record.placeholder) {
      if (content !== null) {
        fail("TERMS_CONTENT_UNEXPECTED",
          "a placeholder version has no content to verify; register a new version for real text");
      }
    } else if (content !== null) {
      if (!hashMatches(content, record.contentHash)) {
        fail("TERMS_CONTENT_HASH_MISMATCH",
          "supplied terms content does not hash to the pinned contentHash; " +
          "version not made effective");
      }
      record.contentVerified = true;
    } else if (!record.contentVerified) {
      fail("TERMS_CONTENT_UNVERIFIED",
        "terms content has not been verified against contentHash; " +
        "pass the approved content to makeEffective");
    }
    // No grace window for a placeholder once real text exists:
    // consent to unpublished terms must stop the moment published
    // terms are effective, not linger for stale clients.
    const previous = this.currentVersion();
    if (acceptPreviousUntil !== null && previous?.placeholder &&
        !record.placeholder) {
      fail("TERMS_PLACEHOLDER_GRACE_REFUSED",
        "a placeholder version gets no grace window once a real version is effective");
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
    const versionRecord = this.#versions.get(version);
    const record = {
      accountId, version, acceptedAt,
      source: typeof source === "string" && source ? source : "registration",
      placeholder: versionRecord.placeholder,
      // SEC-36: named for what it is, and pinned to the exact text
      // hash consented to (null while placeholder — there is no text).
      consentKind: consentKindFor(versionRecord.placeholder),
      contentHash: versionRecord.contentHash ?? null,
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

  /**
   * True only when the account's latest acceptance names the
   * effective version AND is the same kind of consent: a
   * placeholder acceptance never counts toward a real version
   * (SEC-36 — re-consent is required), and a real acceptance must
   * pin the effective version's exact content hash.
   */
  hasAcceptedCurrent(accountId) {
    const current = this.currentVersion();
    if (!current) return false;
    const latest = this.latestAcceptance(accountId);
    if (!latest || latest.version !== current.version) return false;
    if (latest.placeholder !== current.placeholder) return false;
    if (!current.placeholder &&
        latest.contentHash !== current.contentHash) return false;
    return true;
  }

  /**
   * Readiness gate (SEC-36): ok only when a real, hash-verified
   * version is effective. While the effective version is a
   * placeholder this fails with the reason, so production
   * readiness can never go green on unpublished terms.
   */
  readiness() {
    const current = this.currentVersion();
    if (!current) {
      return {
        ok: false, state: "none_effective", version: null,
        placeholder: true, consentKind: "placeholder-consent",
        contentRef: null, contentHash: null,
        reason: "no terms version is effective; consent cannot name published terms",
      };
    }
    if (current.placeholder) {
      return {
        ok: false, state: "placeholder", version: current.version,
        placeholder: true, consentKind: "placeholder-consent",
        contentRef: null, contentHash: null,
        reason: `effective terms ${current.version} is a placeholder: no approved ` +
          "legal text is published (contentRef null), so acceptance records are " +
          "placeholder-consent, not consent to published terms",
      };
    }
    if (!current.contentVerified) {
      return {
        ok: false, state: "unverified", version: current.version,
        placeholder: false, consentKind: "terms-consent",
        contentRef: current.contentRef, contentHash: current.contentHash,
        reason: `effective terms ${current.version} content has not verified ` +
          "against its pinned contentHash",
      };
    }
    return {
      ok: true, state: "effective", version: current.version,
      placeholder: false, consentKind: "terms-consent",
      contentRef: current.contentRef, contentHash: current.contentHash,
      reason: null,
    };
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
    // SEC-36: a snapshot is data, not authority. Every record is
    // re-validated so a tampered/corrupt snapshot cannot flip a
    // placeholder into "real" terms or rewrite a placeholder
    // acceptance as terms-consent.
    const versions = new Map();
    let effective = 0;
    for (const raw of snapshot.versions) {
      const r = { ...raw };
      requireVersionString(r.version);
      if (versions.has(r.version)) {
        fail("TERMS_SNAPSHOT_INVALID", `duplicate terms version in snapshot: ${r.version}`);
      }
      if (!TERMS_STATUSES.includes(r.status)) {
        fail("TERMS_SNAPSHOT_INVALID", `unknown terms status in snapshot: ${r.status}`);
      }
      if (r.status === "effective") effective += 1;
      r.contentRef = r.contentRef ?? null;
      r.contentHash = r.contentHash == null
        ? null : normalizeTermsContentHash(r.contentHash);
      if (r.placeholder === true) {
        if (r.contentRef !== null || r.contentHash !== null) {
          fail("TERMS_SNAPSHOT_INVALID",
            `placeholder terms ${r.version} carries contentRef/contentHash`);
        }
        r.contentVerified = false;
      } else if (r.placeholder === false) {
        if (typeof r.contentRef !== "string" || !r.contentRef.trim() ||
            !r.contentHash) {
          fail("TERMS_SNAPSHOT_INVALID",
            `non-placeholder terms ${r.version} lacks contentRef or a valid contentHash`);
        }
        r.contentVerified = r.contentVerified === true;
      } else {
        fail("TERMS_SNAPSHOT_INVALID",
          `terms ${r.version} placeholder flag is not boolean`);
      }
      versions.set(r.version, r);
    }
    if (effective > 1) {
      fail("TERMS_SNAPSHOT_INVALID", "snapshot has more than one effective terms version");
    }
    const acceptances = snapshot.acceptances.map((raw) => {
      const r = { ...raw };
      const versionRecord = versions.get(r.version);
      if (!versionRecord) {
        fail("TERMS_SNAPSHOT_INVALID",
          `acceptance names unknown terms version: ${r.version}`);
      }
      if (r.placeholder !== versionRecord.placeholder) {
        fail("TERMS_SNAPSHOT_INVALID",
          `acceptance placeholder flag disagrees with terms ${r.version}`);
      }
      const kind = consentKindFor(versionRecord.placeholder);
      if (r.consentKind !== undefined && r.consentKind !== kind) {
        fail("TERMS_SNAPSHOT_INVALID",
          `acceptance consentKind disagrees with terms ${r.version}`);
      }
      r.consentKind = kind;
      const pinned = r.contentHash == null
        ? null : normalizeTermsContentHash(r.contentHash);
      if (r.contentHash != null && pinned !== versionRecord.contentHash) {
        fail("TERMS_SNAPSHOT_INVALID",
          `acceptance contentHash disagrees with terms ${r.version}`);
      }
      // Legacy rows (pre-0006) carry no hash; keep null so a real
      // current version honestly requires re-consent instead of
      // inheriting an unpinned record.
      r.contentHash = pinned;
      return r;
    });
    this.#versions = versions;
    this.#acceptances = acceptances;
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
-- migrations 0005_sec35_mfa_challenge_kill_switch_terms.sql and
-- 0006_sec36_terms_content_hash.sql).
BEGIN;
CREATE TABLE platform_terms_versions (
  version TEXT PRIMARY KEY CHECK (char_length(btrim(version)) BETWEEN 1 AND 64),
  status TEXT NOT NULL CHECK (status IN ('draft', 'effective', 'retired')),
  content_ref TEXT,
  content_hash TEXT,
  content_verified BOOLEAN NOT NULL DEFAULT false,
  placeholder BOOLEAN NOT NULL DEFAULT true,
  effective_from TIMESTAMPTZ,
  accepted_until TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at TIMESTAMPTZ,
  CHECK (placeholder OR (content_ref IS NOT NULL AND content_hash IS NOT NULL)),
  CHECK (NOT placeholder OR (content_ref IS NULL AND content_hash IS NULL)),
  CHECK (content_hash IS NULL OR content_hash ~ '^sha256:[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX platform_terms_one_effective
  ON platform_terms_versions (status) WHERE status = 'effective';
CREATE TABLE platform_terms_acceptances (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id TEXT NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  version TEXT NOT NULL REFERENCES platform_terms_versions (version),
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'registration',
  placeholder BOOLEAN NOT NULL DEFAULT true,
  consent_kind TEXT NOT NULL DEFAULT 'placeholder-consent'
    CHECK (consent_kind IN ('placeholder-consent', 'terms-consent')),
  content_hash TEXT,
  CHECK ((placeholder AND consent_kind = 'placeholder-consent'
          AND content_hash IS NULL)
      OR (NOT placeholder AND consent_kind = 'terms-consent'))
);
CREATE INDEX platform_terms_acceptances_account_idx
  ON platform_terms_acceptances (account_id, id DESC);
ALTER TABLE platform_terms_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances FORCE ROW LEVEL SECURITY;
COMMIT;
`;
