import { createHash } from "node:crypto";
import { fail, SubdomainError } from "./errors.js";
import { slugShapeError } from "../slug.js";
import {
  classifyHost, assertSessionHost, normalizeRootDomain,
} from "./host.js";
import {
  AVAILABILITY_MESSAGES, ERROR_MESSAGES, SETTINGS_LABELS, localized,
} from "./messages.js";
import { MemorySubdomainStore } from "./memory-store.js";

const DAY_MS = 86_400_000;
const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export const DEFAULT_SUBDOMAIN_CONFIG = Object.freeze({
  checkLimit: 60, // availability checks per actor+tenant per window
  checkWindowMs: 60 * 60 * 1000,
  mutationLimit: 20, // claim/rename/release attempts per window
  mutationWindowMs: DAY_MS,
  renameCap: 3, // successful renames per tenant per rename window
  renameWindowMs: 30 * DAY_MS,
  reuseBanDays: 365,
});

/**
 * Authorized subdomain layer (steps 41-45) over a SubdomainStore.
 *
 * Required ports, both fail-closed:
 * - authorize({actorAccountId, tenantId, action}) -> exactly true.
 *   Actions: read | check | claim | rename | release. No port, a
 *   throw, or any non-true value denies. The actor always comes from
 *   the session argument, never from the request body.
 * - reservedChecker({name, context:"subdomain"}) ->
 *   {reserved:boolean, reason?} (the 46-50 contract; see
 *   reserved-adapter.js). A throw or malformed answer is
 *   RESERVED_CHECK_UNAVAILABLE — the name is never waved through.
 *
 * Honest DNS state: a claimed slug is a database claim. It is only
 * `servableViaDns` when the Coordinator configures wildcardDnsProven
 * after real wildcard DNS + TLS proof; this code never proves DNS.
 */
export class SubdomainService {
  constructor({
    store = new MemorySubdomainStore(),
    authorize,
    reservedChecker,
    killSwitch = null,
    rootDomain = null,
    allowLocalhostRoot = false,
    systemPanels = [],
    trustForwardedHost = false,
    wildcardDnsProven = false,
    now = () => new Date(),
    onEvent = null,
    config = {},
  } = {}) {
    if (typeof authorize !== "function") {
      throw new TypeError(
        "SubdomainService requires an authorize port (fail closed)");
    }
    if (typeof reservedChecker !== "function") {
      throw new TypeError(
        "SubdomainService requires a reservedChecker port (fail closed)");
    }
    for (const panel of systemPanels) {
      if (slugShapeError(panel) || panel !== panel.trim().toLowerCase()) {
        throw new TypeError(`systemPanels entry is not a valid label: ${panel}`);
      }
    }
    this.store = store;
    this.authorizePort = authorize;
    this.reservedChecker = reservedChecker;
    this.killSwitch = killSwitch;
    this.rootDomain = normalizeRootDomain(rootDomain, { allowLocalhostRoot });
    this.systemPanels = [...systemPanels];
    this.trustForwardedHost = trustForwardedHost === true;
    this.wildcardDnsProven = wildcardDnsProven === true;
    this.nowFn = now;
    this.onEvent = onEvent;
    this.config = { ...DEFAULT_SUBDOMAIN_CONFIG, ...config };
    for (const key of ["checkLimit", "mutationLimit", "renameCap"]) {
      if (!Number.isInteger(this.config[key]) || this.config[key] < 1) {
        throw new TypeError(`config.${key} must be a positive integer`);
      }
    }
    this.inFlight = new Map(); // actor|tenant|key -> {fingerprint, promise}
    this.tenantChains = new Map(); // tenantId -> promise chain (mutex)
  }

  now() { return new Date(this.nowFn()); }
  #iso(d = this.now()) { return d.toISOString(); }

  get dnsState() {
    if (!this.rootDomain) return "root_domain_not_configured";
    return this.wildcardDnsProven
      ? "wildcard_dns_proven" : "wildcard_dns_unproven";
  }

  #validateActorTenant(actorAccountId, tenantId) {
    for (const [field, value] of [["actorAccountId", actorAccountId],
      ["tenantId", tenantId]]) {
      if (typeof value !== "string" || !value || value !== value.trim() ||
          value.length > 200 || /[\u0000-\u001F\u007F]/.test(value)) {
        fail("VALIDATION_ERROR", `${field} is required`, { field });
      }
    }
    return [actorAccountId, tenantId];
  }

  #validateInput(input, allowedFields) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail("VALIDATION_ERROR", "request body must be an object");
    }
    for (const key of Object.keys(input)) {
      if (!allowedFields.includes(key)) {
        // The offending field name is not reflected back.
        fail("VALIDATION_ERROR", "unknown or forbidden field in request");
      }
    }
    return input;
  }

  #validateLocale(locale) {
    if (locale === undefined || locale === null) return "bn";
    if (locale !== "bn" && locale !== "en") {
      fail("VALIDATION_ERROR", "locale must be bn or en", { field: "locale" });
    }
    return locale;
  }

  async #authorize(actorAccountId, tenantId, action) {
    let allowed;
    try {
      allowed = await this.authorizePort({ actorAccountId, tenantId, action });
    } catch {
      allowed = false; // fail closed; outage detail is not leaked
    }
    if (allowed !== true) {
      // Unknown tenant and unauthorized actor get the same answer.
      fail("SUBDOMAIN_FORBIDDEN", "not permitted for this workspace");
    }
  }

  #normalizeName(raw) {
    const err = slugShapeError(raw);
    if (err) fail("VALIDATION_ERROR", err, { field: "slug" });
    return raw.trim().toLowerCase();
  }

  async #reserved(name) {
    let result;
    try {
      result = await this.reservedChecker({ name, context: "subdomain" });
    } catch {
      fail("RESERVED_CHECK_UNAVAILABLE", "reserved-name check unavailable");
    }
    if (!result || typeof result !== "object" ||
        typeof result.reserved !== "boolean") {
      fail("RESERVED_CHECK_UNAVAILABLE", "reserved-name check unavailable");
    }
    return result.reserved;
  }

  async #reserveBudget(actorAccountId, tenantId, kind) {
    const isCheck = kind === "check";
    const reservation = await this.store.reserveAttempt({
      actorAccountId, tenantId, kind, at: this.#iso(),
      windowMs: isCheck ? this.config.checkWindowMs
        : this.config.mutationWindowMs,
      limit: isCheck ? this.config.checkLimit : this.config.mutationLimit,
    });
    if (!reservation.allowed) {
      fail("SUBDOMAIN_RATE_LIMITED", "too many attempts",
        { retryAfterMs: reservation.retryAfterMs });
    }
    return reservation;
  }

  #view(record, extra = {}) {
    if (!record) return null;
    return {
      slug: record.slug,
      tenantId: record.tenantId,
      status: record.status,
      fqdn: this.rootDomain ? `${record.slug}.${this.rootDomain}` : null,
      dnsState: this.dnsState,
      servableViaDns: record.status === "active" &&
        this.dnsState === "wildcard_dns_proven",
      claimedAt: record.claimedAt ?? null,
      releasedAt: record.releasedAt ?? null,
      ...extra,
    };
  }

  async #statusFor(slug, tenantId) {
    if (await this.#reserved(slug)) return "reserved";
    const rec = await this.store.getSlug(slug);
    if (!rec) return "available";
    if (rec.status === "active") {
      return rec.tenantId === tenantId ? "yours" : "taken";
    }
    if (rec.status === "banned") return "reserved";
    const banUntil = rec.reuseBanUntil ? new Date(rec.reuseBanUntil) : null;
    if (banUntil && banUntil > this.now() && rec.tenantId !== tenantId) {
      return "reuse_banned";
    }
    return "available";
  }

  #availabilityView(slug, status, locale) {
    return {
      slug,
      status,
      available: status === "available",
      // No owner, no matched reserved name, no ban-end date.
      message: localized(AVAILABILITY_MESSAGES, status, locale),
      messages: { ...AVAILABILITY_MESSAGES[status] },
    };
  }

  async checkAvailability(actorAccountId, tenantId, input = {}) {
    [actorAccountId, tenantId] =
      this.#validateActorTenant(actorAccountId, tenantId);
    this.#validateInput(input, ["slug", "locale"]);
    const locale = this.#validateLocale(input.locale);
    await this.#authorize(actorAccountId, tenantId, "check");
    if (slugShapeError(input.slug)) {
      const slug = typeof input.slug === "string" &&
          input.slug.trim().length <= 64
        ? input.slug.trim().toLowerCase() : null;
      return this.#availabilityView(slug, "invalid", locale);
    }
    const slug = this.#normalizeName(input.slug);
    await this.#reserveBudget(actorAccountId, tenantId, "check");
    const status = await this.#statusFor(slug, tenantId);
    return this.#availabilityView(slug, status, locale);
  }

  async suggest(actorAccountId, tenantId, input = {}) {
    [actorAccountId, tenantId] =
      this.#validateActorTenant(actorAccountId, tenantId);
    this.#validateInput(input, ["base", "limit", "locale"]);
    this.#validateLocale(input.locale);
    await this.#authorize(actorAccountId, tenantId, "check");
    const limit = input.limit === undefined ? 5 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 5) {
      fail("VALIDATION_ERROR", "limit must be an integer 1-5",
        { field: "limit" });
    }
    if (typeof input.base !== "string" || input.base.length > 200) {
      fail("VALIDATION_ERROR", "base is required", { field: "base" });
    }
    const stem = input.base.trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
      .replace(/-{2,}/g, "-").slice(0, 32).replace(/-+$/, "");
    if (stem.length < 3) return { suggestions: [] };
    await this.#reserveBudget(actorAccountId, tenantId, "check");
    const candidates = [stem, `${stem}-school`, `${stem}-online`,
      `${stem}-bd`,
      ...Array.from({ length: 20 }, (_, i) => `${stem}-${i + 2}`)];
    const suggestions = [];
    for (const candidate of candidates) {
      if (suggestions.length >= limit) break;
      if (slugShapeError(candidate)) continue;
      if (await this.#statusFor(candidate, tenantId) === "available") {
        suggestions.push(candidate);
      }
    }
    return { suggestions };
  }

  async getCurrent(actorAccountId, tenantId) {
    [actorAccountId, tenantId] =
      this.#validateActorTenant(actorAccountId, tenantId);
    await this.#authorize(actorAccountId, tenantId, "read");
    const record = await this.store.getActiveSlugForTenant(tenantId);
    return {
      current: this.#view(record),
      dnsState: this.dnsState,
      rootDomain: this.rootDomain,
    };
  }

  /** Settings-screen contract: same truth as the API, both languages. */
  async settingsView(actorAccountId, tenantId, input = {}) {
    [actorAccountId, tenantId] =
      this.#validateActorTenant(actorAccountId, tenantId);
    this.#validateInput(input, ["locale"]);
    const locale = this.#validateLocale(input.locale);
    await this.#authorize(actorAccountId, tenantId, "read");
    const record = await this.store.getActiveSlugForTenant(tenantId);
    const claimEnabled = !this.killSwitch ||
      this.killSwitch.isEnabled("slugClaim");
    const labels = Object.fromEntries(
      Object.entries(SETTINGS_LABELS).map(([k, v]) => [k, v[locale]]));
    return {
      locale,
      labels,
      current: this.#view(record),
      emptyState: record ? null : labels.noAddress,
      dnsState: this.dnsState,
      dnsNote: this.dnsState === "wildcard_dns_proven"
        ? labels.dnsProven : labels.dnsUnproven,
      field: {
        name: "slug", minLength: 3, maxLength: 40,
        pattern: "[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?",
        autoCapitalize: "none", autoCorrect: "off", spellCheck: false,
        suffix: this.rootDomain ? `.${this.rootDomain}` : null,
      },
      actions: {
        check: { enabled: true, reason: null },
        claim: {
          enabled: claimEnabled && !record,
          reason: !claimEnabled ? "disabled"
            : record ? "already_has_address" : null,
        },
        rename: {
          enabled: claimEnabled && Boolean(record),
          reason: !claimEnabled ? "disabled"
            : record ? null : "no_address",
        },
        // Release is never kill-switch gated.
        release: {
          enabled: Boolean(record),
          reason: record ? null : "no_address",
        },
      },
      availabilityMessages: Object.fromEntries(
        Object.entries(AVAILABILITY_MESSAGES)
          .map(([k, v]) => [k, v[locale]])),
      errorMessages: Object.fromEntries(
        Object.entries(ERROR_MESSAGES).map(([k, v]) => [k, v[locale]])),
      oldAddressNote: labels.oldAddressNote,
    };
  }

  #serializeTenant(tenantId, fn) {
    const previous = this.tenantChains.get(tenantId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    // Keep the chain alive without leaking rejections; drop the
    // entry once settled so the map does not grow per tenant forever.
    const tracked = run.catch(() => {});
    this.tenantChains.set(tenantId, tracked);
    tracked.then(() => {
      if (this.tenantChains.get(tenantId) === tracked) {
        this.tenantChains.delete(tenantId);
      }
    });
    return run;
  }

  async #mutate(kind, actorAccountId, tenantId, input) {
    [actorAccountId, tenantId] =
      this.#validateActorTenant(actorAccountId, tenantId);
    const nameField = kind === "rename" ? "newSlug" : "slug";
    this.#validateInput(input,
      [nameField, "idempotencyKey", "locale",
        ...(kind === "release" ? ["reason"] : [])]);
    const locale = this.#validateLocale(input.locale);
    const slug = this.#normalizeName(input[nameField]);
    const key = input.idempotencyKey;
    if (typeof key !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      fail("VALIDATION_ERROR",
        "idempotencyKey must be 16-128 chars of [A-Za-z0-9_-]",
        { field: "idempotencyKey" });
    }
    if (kind === "release" && input.reason !== undefined &&
        (typeof input.reason !== "string" || input.reason.length > 500 ||
         /[\u0000-\u001F\u007F]/.test(input.reason))) {
      fail("VALIDATION_ERROR", "reason is invalid", { field: "reason" });
    }
    await this.#authorize(actorAccountId, tenantId, kind);
    const fingerprint = sha256(`${kind}:${slug}`);
    const flightKey = `${actorAccountId}\n${tenantId}\n${key}`;
    const inFlight = this.inFlight.get(flightKey);
    if (inFlight) {
      if (inFlight.fingerprint !== fingerprint) {
        fail("IDEMPOTENCY_CONFLICT",
          "idempotency key reused with different input");
      }
      return inFlight.promise;
    }
    const promise = this.#serializeTenant(tenantId, async () => {
      const existing = await this.store.getRequest(
        { actorAccountId, tenantId, idempotencyKey: key });
      if (existing) {
        if (existing.fingerprint !== fingerprint ||
            existing.kind !== kind) {
          fail("IDEMPOTENCY_CONFLICT",
            "idempotency key reused with different input");
        }
        return { ...structuredClone(existing.result), replayed: true,
          replayRecorded: true, auditHookDelivered: null };
      }
      if (kind !== "release" && this.killSwitch &&
          !this.killSwitch.isEnabled("slugClaim")) {
        fail("SUBDOMAIN_DISABLED", "slug claims are disabled");
      }
      await this.#reserveBudget(actorAccountId, tenantId, "mutation");
      const currentForRename = kind === "rename"
        ? await this.store.getActiveSlugForTenant(tenantId) : null;
      const isNoopRename = kind === "rename" &&
        currentForRename?.slug === slug;
      if (kind === "rename" && !isNoopRename) {
        const since = new Date(
          this.now().getTime() - this.config.renameWindowMs).toISOString();
        const renames = await this.store.countSuccessfulRenames(
          { tenantId, since });
        if (renames >= this.config.renameCap) {
          fail("RENAME_LIMIT_EXCEEDED", "rename limit reached");
        }
      }
      if (kind !== "release" && !isNoopRename &&
          await this.#reserved(slug)) {
        fail("NAME_RESERVED", "slug is reserved", { slug });
      }
      const at = this.#iso();
      const reuseBanUntil = new Date(
        this.now().getTime() + this.config.reuseBanDays * DAY_MS)
        .toISOString();
      let outcome;
      try {
        if (kind === "claim") {
          outcome = await this.store.claim(
            { slug, tenantId, actorAccountId, at });
        } else if (kind === "rename") {
          const current = currentForRename;
          if (!current) {
            fail("SLUG_NOT_YOURS", "tenant has no active slug to rename");
          }
          outcome = await this.store.rename({
            tenantId, oldSlug: current.slug, newSlug: slug,
            actorAccountId, at, reuseBanUntil,
          });
        } else {
          outcome = await this.store.release({
            tenantId, slug, actorAccountId, at, reuseBanUntil,
            reason: input.reason ?? null,
          });
        }
      } catch (err) {
        if (err instanceof SubdomainError) throw err;
        // Internal store detail is not leaked; the store guarantees
        // the previous address is intact on failure.
        fail("SUBDOMAIN_FAILED", "subdomain change did not complete");
      }
      const result = this.#view(outcome.record, {
        duplicate: outcome.duplicate === true,
        ...(kind === "rename"
          ? { previousSlug: outcome.previousSlug } : {}),
        message: kind === "release"
          ? localized(AVAILABILITY_MESSAGES, "reuse_banned", locale)
          : null,
      });
      let replayRecorded = true;
      try {
        await this.store.putRequest({
          actorAccountId, tenantId, idempotencyKey: key, kind,
          fingerprint, status: "succeeded", result, createdAt: at,
        });
      } catch {
        replayRecorded = false; // honest flag, never fake success
      }
      let auditHookDelivered = null;
      if (this.onEvent) {
        try {
          await this.onEvent({ kind, tenantId, actorAccountId,
            slug: outcome.record.slug, at });
          auditHookDelivered = true;
        } catch {
          auditHookDelivered = false;
        }
      }
      return { ...result, replayed: false, replayRecorded,
        auditHookDelivered };
    });
    this.inFlight.set(flightKey, { fingerprint, promise });
    try {
      return await promise;
    } finally {
      if (this.inFlight.get(flightKey)?.promise === promise) {
        this.inFlight.delete(flightKey);
      }
    }
  }

  claim(actorAccountId, tenantId, input) {
    return this.#mutate("claim", actorAccountId, tenantId, input);
  }

  rename(actorAccountId, tenantId, input) {
    return this.#mutate("rename", actorAccountId, tenantId, input);
  }

  release(actorAccountId, tenantId, input) {
    return this.#mutate("release", actorAccountId, tenantId, input);
  }

  /**
   * Resolve an inbound request host to a tenant context. Only an
   * exact active slug yields a tenant; a session tenant that does not
   * match the host tenant fails closed.
   */
  async resolveRequestHost(headers = {}, { sessionTenantId = null } = {}) {
    const options = {
      rootDomain: this.rootDomain,
      systemPanels: this.systemPanels,
      trustForwardedHost: this.trustForwardedHost,
      resolutionEnabled: !this.killSwitch ||
        this.killSwitch.isEnabled("resolution"),
    };
    let context = classifyHost(headers, () => null, options);
    if (context.kind === "not_found" && context.slug) {
      const record = await this.store.getSlug(context.slug);
      context = classifyHost(headers, () => record, options);
    }
    const tenantId = assertSessionHost(context, sessionTenantId);
    return {
      ...context,
      tenantId,
      dnsState: this.dnsState,
      servableViaDns: context.servable &&
        this.dnsState === "wildcard_dns_proven",
    };
  }
}
